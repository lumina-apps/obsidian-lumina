/**
 * voiceNoteProcessor.ts
 *
 * 사용자가 Lumina에 이미 연결·검증한 LLM 프로바이더(createProvider)만을 사용해
 * 전사 텍스트를 교정·구조화하고, 기존 볼트 노트 기반 자동 위키링크([[...]])를 적용합니다.
 */

import { App, Notice, TFile } from 'obsidian';
import { get } from 'svelte/store';
import type LuminaPlugin from '../../../main';
import { createProvider, isLocalProvider } from '../../../core/llm-providers';
import {
	chatWithTruncationRetry,
	resolveSafeMaxOutputTokens,
} from '../../../core/llm-providers/reasoningSafeCall';
import { debugLogger } from '../../../shared/debugLogger';
import {
	applyAutoLink,
	calculateAutoLinks,
	calculateAutoLinksForDraft,
} from '../../../core/mcp/server/handlers/utils/autoLinker';
import { sessionModelId, sessionProviderId } from '../../../core/store/chatStore';
import { getActiveProjectDefaultChatModel } from '../../../core/vault/vaultLlmHelper';
import { t } from '../../../shared/locales/helpers';
import { isCliProvider, PROVIDER_LABELS, type LLMProviderConfig } from '../../../shared/types/settings.types';
import type {
	ResolvedVoiceLlmInfo,
	TranscriptSegment,
	VoiceNotePreferences,
	VoiceTemplateId,
} from '../../../shared/types/voice.types';
import { getVoiceEligibleLlmProviders } from '../voicePreferences';
import { resolveVoiceCustomTemplate } from './voiceCustomTemplate';
import { buildVoiceFormattingMessages, cleanFormattedVoiceOutput } from './voicePrompts';

/** 음성 노트 정리 최소 출력 토큰 상한 (추론 토큰 소진 및 verbatim 장문 잘림 방지) */
const VOICE_MIN_OUTPUT_TOKENS = 8192;

export { getVoiceEligibleLlmProviders };

/**
 * 노트 정리 속도를 저하시키는 추론(Reasoning) 전용 모델인지 판별합니다.
 */
export function isSlowReasoningModel(modelId: string): boolean {
	const lower = modelId.toLowerCase();
	return (
		/(?:^|[_\W/-])(r1|o1|o3|o4)(?:$|[_\W/-])/.test(lower) ||
		lower.includes('qwq') ||
		lower.includes('reasoning') ||
		lower.includes('reasoner') ||
		lower.includes('thinking')
	);
}

/**
 * 템플릿 성격과 사용자 설정에 따라 최적의 연결 LLM 프로바이더와 모델을 결정합니다.
 * - 사용자 지정 모델이 있으면 항상 1순위
 * - 'verbatim'(그대로 받아쓰기): 속도가 최우선이므로 Task 모델 -> Quick Action 모델 -> 주력 채팅 모델 순
 * - 'clean'/'meeting'(정리/회의록): 품질이 최우선이므로 현재 주력 채팅 모델(단, 느린 추론 모델·CLI는 자동 우회) -> Task 모델 -> Quick Action 모델 순
 */
export function resolveVoiceLlmProviderAndModel(
	plugin: LuminaPlugin,
	prefs: Required<VoiceNotePreferences>,
	templateId: VoiceTemplateId = 'clean',
): { providerConfig: LLMProviderConfig; modelId: string } | null {
	const eligible = getVoiceEligibleLlmProviders(plugin.settings.connections.providers);
	if (eligible.length === 0) return null;

	const findExact = (
		providerId?: string,
		modelId?: string,
		opts?: { excludeCli?: boolean; excludeReasoning?: boolean },
	) => {
		if (!providerId || !modelId) return null;
		const prov = eligible.find((p) => p.id === providerId);
		if (!prov) return null;
		if (opts?.excludeCli && isCliProvider(prov.type)) return null;
		if (opts?.excludeReasoning && isSlowReasoningModel(modelId)) return null;
		return { providerConfig: prov, modelId };
	};

	// 1. 사용자가 Voice-to-Note 설정에서 명시적으로 지정한 모델은 항상 최우선
	const fromPrefs = findExact(prefs.llmProviderId, prefs.llmModelId);
	if (fromPrefs) return fromPrefs;

	const { connections } = plugin.settings;
	const activeSessionId = get(sessionProviderId) ?? undefined;
	const activeModelId = get(sessionModelId) ?? undefined;
	const projectDefault = getActiveProjectDefaultChatModel(plugin.settings);

	// 2. 그대로 받아쓰기(verbatim): 단순 추임새·오탈자 교정이므로 빠른 Task / QuickAction 모델 우선
	if (templateId === 'verbatim') {
		const fastTask = findExact(connections.taskProviderId, connections.taskModelId, {
			excludeCli: true,
			excludeReasoning: true,
		});
		if (fastTask) return fastTask;

		const fastQa = findExact(connections.quickActionProviderId, connections.quickActionModelId, {
			excludeCli: true,
			excludeReasoning: true,
		});
		if (fastQa) return fastQa;
	}

	// 3. 깔끔 정리 / 회의록 (또는 verbatim 폴백): 주력 채팅 모델 → 프로젝트 기본 채팅 모델 우선 (단, 느린 추론 모델이나 CLI는 우회)
	const fastSession = findExact(activeSessionId, activeModelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fastSession) return fastSession;

	const fastProjectDefault = findExact(projectDefault?.providerId, projectDefault?.modelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fastProjectDefault) return fastProjectDefault;

	const fromTask = findExact(connections.taskProviderId, connections.taskModelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fromTask) return fromTask;

	const fromQa = findExact(connections.quickActionProviderId, connections.quickActionModelId, {
		excludeCli: true,
		excludeReasoning: true,
	});
	if (fromQa) return fromQa;

	// 4. 비-CLI · 비-추론 일반 모델 탐색
	for (const prov of eligible) {
		if (isCliProvider(prov.type)) continue;
		const fastModel = prov.availableModels.find((m) => !isSlowReasoningModel(m));
		if (fastModel) {
			return { providerConfig: prov, modelId: fastModel };
		}
	}

	// 5. 최후 폴백 (추론 모델이나 CLI밖에 없는 경우)
	const anySession = findExact(activeSessionId, activeModelId);
	if (anySession) return anySession;

	const anyProjectDefault = findExact(projectDefault?.providerId, projectDefault?.modelId);
	if (anyProjectDefault) return anyProjectDefault;

	const nonCli = eligible.find((p) => !isCliProvider(p.type));
	const chosen = nonCli ?? eligible[0];
	return { providerConfig: chosen, modelId: chosen.availableModels[0] };
}

/**
 * 스튜디오 헤더 칩 및 미설정 경고 배너 표시를 위한 무예외 후처리 LLM 정보 조회 헬퍼.
 */
export function getResolvedVoiceLlmInfo(
	plugin: LuminaPlugin,
	prefs: Required<VoiceNotePreferences>,
	templateId: VoiceTemplateId = 'clean',
): ResolvedVoiceLlmInfo | null {
	try {
		const resolved = resolveVoiceLlmProviderAndModel(plugin, prefs, templateId);
		if (!resolved) return null;
		return {
			providerName:
				PROVIDER_LABELS[resolved.providerConfig.type] ?? resolved.providerConfig.type,
			modelId: resolved.modelId,
		};
	} catch {
		return null;
	}
}

function getParentFolderPath(filePath: string): string {
	const idx = filePath.lastIndexOf('/');
	return idx > 0 ? filePath.slice(0, idx) : '';
}

/**
 * 볼트 내 마크다운 노트 제목 목록을 문맥 우선순위(전사문 언급 > 연결·동일 폴더 > 최근 수정순)로 수집합니다.
 */
export function collectVaultNoteTitles(
	app: App,
	excludeFile: TFile | null,
	limit: number = 40,
	options?: { transcript?: string },
): string[] {
	if (limit <= 0) return [];
	const files = app.vault.getMarkdownFiles();
	const transcriptNorm = options?.transcript?.trim()
		? options.transcript.normalize('NFC').toLowerCase()
		: '';

	const excludeParent = excludeFile
		? excludeFile.parent?.path ?? getParentFolderPath(excludeFile.path)
		: null;
	const linkedTargets = new Set<string>();
	if (excludeFile) {
		const resolved = app.metadataCache?.resolvedLinks?.[excludeFile.path];
		if (resolved && typeof resolved === 'object') {
			for (const targetPath of Object.keys(resolved)) {
				linkedTargets.add(targetPath);
			}
		}
	}

	interface RankedCandidate {
		title: string;
		tier: 1 | 2 | 3 | 4;
		titleLen: number;
		mtime: number;
	}

	const candidates: RankedCandidate[] = [];
	for (const f of files) {
		if (excludeFile && f.path === excludeFile.path) continue;
		const title = f.basename.trim();
		if (!title) continue;

		const normTitle = title.normalize('NFC').toLowerCase();
		const mtime = f.stat?.mtime ?? 0;

		let tier: 1 | 2 | 3 | 4 = 4;
		if (transcriptNorm && normTitle.length >= 2 && transcriptNorm.includes(normTitle)) {
			tier = 1;
		} else if (linkedTargets.has(f.path)) {
			tier = 2;
		} else if (
			excludeParent !== null &&
			(f.parent?.path ?? getParentFolderPath(f.path)) === excludeParent
		) {
			tier = 3;
		}

		candidates.push({
			title,
			tier,
			titleLen: normTitle.length,
			mtime,
		});
	}

	candidates.sort((a, b) => {
		if (a.tier !== b.tier) return a.tier - b.tier;
		if (a.tier === 1 && a.titleLen !== b.titleLen) return b.titleLen - a.titleLen;
		return b.mtime - a.mtime;
	});

	const titles: string[] = [];
	const seen = new Set<string>();
	for (const item of candidates) {
		const key = item.title.normalize('NFC').toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		titles.push(item.title);
		if (titles.length >= limit) break;
	}
	return titles;
}

/**
 * 대상 파일이 없는 새 노트 생성 시에도 볼트 전체 노트 제목·별칭으로 자동 위키링크를 적용합니다.
 */
function applyVaultAutoLinksForNewNote(app: App, content: string): string {
	const allFiles = app.vault.getMarkdownFiles();
	const termsMap = new Map<string, string>();

	for (const f of allFiles) {
		const normalized = f.basename.normalize('NFC');
		const lower = normalized.toLowerCase();
		if (!termsMap.has(lower)) {
			termsMap.set(lower, normalized);
		}
		const cache = app.metadataCache?.getFileCache?.(f);
		const fm: Record<string, unknown> | undefined = cache?.frontmatter;
		const rawAliases = fm?.aliases;
		if (rawAliases) {
			const aliases: unknown[] = Array.isArray(rawAliases) ? rawAliases : [rawAliases];
			for (const alias of aliases) {
				if (typeof alias === 'string' && alias.trim()) {
					const normAlias = alias.trim().normalize('NFC');
					const aliasLower = normAlias.toLowerCase();
					if (!termsMap.has(aliasLower)) {
						termsMap.set(aliasLower, normalized);
					}
				}
			}
		}
	}

	const terms = Array.from(termsMap.entries())
		.map(([lower, path]) => ({ originalTerm: lower, path }))
		.sort((a, b) => b.originalTerm.length - a.originalTerm.length);

	return applyAutoLink(content, terms).newContent;
}

/**
 * 무료 티어 후처리 바에서 잠금 해제 가치를 안내하기 위해
 * 본문에 결정론적으로 자동 연결 가능한 기존 볼트 노트 수를 API 비용 없이 계산합니다.
 */
export function countPotentialVaultWikiLinks(
	app: App,
	targetFile: TFile | null,
	content: string,
): number {
	if (!content.trim()) return 0;
	try {
		return targetFile
			? calculateAutoLinks(app, targetFile, content).linksAdded
			: calculateAutoLinksForDraft(app, content).linksAdded;
	} catch {
		return 0;
	}
}

export interface ProcessTranscriptParams {
	plugin: LuminaPlugin;
	prefs: Required<VoiceNotePreferences>;
	templateId: VoiceTemplateId;
	rawTranscript: string;
	segments: TranscriptSegment[];
	targetFile: TFile | null;
	userMemoDiff?: string;
	audioVaultPath?: string | null;
	allowFrontmatter?: boolean;
	/** 대상 파일이 없는 스튜디오 초안 모드 등에서 사용할 노트 제목 재정의 */
	titleOverride?: string;
	/** 저장 시점까지 오디오 파일 저장을 미루는 경우 본문 `{{audio}}`를 플레이스홀더로 유지할지 여부 */
	deferAudioEmbed?: boolean;
	signal?: AbortSignal;
	onStage?: (step: 2 | 3) => void;
}

export interface ProcessTranscriptOutput {
	/** LLM으로 정리되고(가능한 경우) 위키링크가 적용된 마크다운 본문 */
	formattedBody: string;
	/** LLM 후처리 수행 여부 (false면 원문 폴백) */
	usedLlm: boolean;
	/** 커스텀 템플릿 미존재 폴백을 반영한 실제 적용 템플릿 ID */
	effectiveTemplateId?: VoiceTemplateId;
	/** 새 노트 생성 시 상단에 결합할 커스텀 템플릿 프론트매터 */
	frontmatter?: Record<string, unknown> | null;
	/** 커스텀 템플릿 `{{audio}}` 포함으로 상단 오디오 자동 임베드 억제 여부 */
	suppressAudioEmbed?: boolean;
	/** 커스텀 템플릿 `{{transcript}}`/`{{timeline}}` 포함으로 하단 원본 콜아웃 억제 여부 */
	suppressRawTranscript?: boolean;
}

/**
 * 전사 결과를 사용자 연결 LLM으로 구조화하고 볼트 위키링크를 자동 연결합니다.
 */
export async function processTranscriptToNote(
	params: ProcessTranscriptParams,
): Promise<ProcessTranscriptOutput> {
	const { plugin, prefs, templateId, rawTranscript, segments, targetFile, userMemoDiff, signal } = params;

	const effectiveTitle = params.titleOverride?.trim() || targetFile?.basename || '';
	let effectiveTemplateId: VoiceTemplateId = templateId;
	let customTemplateInstruction: string | undefined;
	let frontmatter: Record<string, unknown> | null = null;
	let suppressAudioEmbed = false;
	let suppressRawTranscript = false;

	if (templateId === 'custom') {
		const resolvedCustom = await resolveVoiceCustomTemplate({
			app: plugin.app,
			templatePath: prefs.customTemplatePath,
			title: effectiveTitle,
			rawTranscript,
			segments,
			audioVaultPath: params.audioVaultPath ?? null,
			userMemoDiff,
			includeFrontmatter: params.allowFrontmatter ?? targetFile === null,
			deferAudioEmbed: params.deferAudioEmbed,
		});
		if (resolvedCustom.found) {
			customTemplateInstruction = resolvedCustom.promptInstruction;
			frontmatter = resolvedCustom.frontmatter;
			suppressAudioEmbed = resolvedCustom.suppressAudioEmbed;
			suppressRawTranscript = resolvedCustom.suppressRawTranscript;
		} else {
			new Notice(
				t('voiceNote.notices.customTemplateFallback', {
					path: prefs.customTemplatePath.trim() || '-',
				}),
			);
			effectiveTemplateId = 'clean';
		}
	}

	const resolved = resolveVoiceLlmProviderAndModel(plugin, prefs, effectiveTemplateId);
	if (!resolved) {
		let fallback = rawTranscript.trim();
		if (prefs.autoWikiLink && fallback) {
			fallback = targetFile
				? calculateAutoLinks(plugin.app, targetFile, fallback).newContent
				: applyVaultAutoLinksForNewNote(plugin.app, fallback);
		}
		return {
			formattedBody: fallback,
			usedLlm: false,
			effectiveTemplateId,
		};
	}

	params.onStage?.(2);
	const vaultNoteTitles = collectVaultNoteTitles(plugin.app, targetFile, 40, {
		transcript: rawTranscript,
	});
	const messages = buildVoiceFormattingMessages({
		templateId: effectiveTemplateId,
		rawTranscript,
		segments,
		userMemoDiff,
		activeNoteTitle: effectiveTitle || undefined,
		customVocabulary: prefs.customVocabulary,
		vaultNoteTitles,
		responseLanguage: plugin.settings.chat.responseLanguage,
		customTemplateInstruction,
	});

	params.onStage?.(3);
	const provider = createProvider(resolved.providerConfig);
	const isLocal = isLocalProvider(resolved.providerConfig.type, resolved.providerConfig.baseUrl);
	const maxOutputTokens = resolveSafeMaxOutputTokens(
		plugin.settings.chat.maxOutputTokens,
		VOICE_MIN_OUTPUT_TOKENS,
	);
	const result = await chatWithTruncationRetry({
		provider,
		messages,
		options: {
			model: resolved.modelId,
			temperature: 0.3,
			maxOutputTokens,
			// 그대로 받아쓰기(verbatim) 또는 로컬 프로바이더는 1차부터 추론 비활성화 우선 시도
			...(effectiveTemplateId === 'verbatim' || isLocal ? { reasoning: { effort: 'off' as const } } : {}),
			signal,
			ttftTimeoutMs: plugin.settings.chat.ttftTimeoutMs,
			interTokenTimeoutMs: plugin.settings.chat.interTokenTimeoutMs,
		},
		cleanOutput: cleanFormattedVoiceOutput,
	});

	if (result.truncated) {
		debugLogger.logWarn(
			'voice',
			`Voice note formatting remained truncated after retry (finishReason: ${result.finishReason ?? 'unknown'})`,
		);
	}

	let formattedBody = result.cleanedContent;
	if (!formattedBody) {
		debugLogger.logWarn(
			'voice',
			'Voice note formatting returned empty output after retry; falling back to raw transcript.',
		);
		formattedBody = rawTranscript.trim();
	}

	if (prefs.autoWikiLink && formattedBody) {
		formattedBody = targetFile
			? calculateAutoLinks(plugin.app, targetFile, formattedBody).newContent
			: applyVaultAutoLinksForNewNote(plugin.app, formattedBody);
	}

	return {
		formattedBody,
		usedLlm: true,
		effectiveTemplateId,
		frontmatter,
		suppressAudioEmbed,
		suppressRawTranscript,
	};
}
