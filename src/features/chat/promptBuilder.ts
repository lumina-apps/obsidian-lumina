import { getActiveProject } from "../../core/store/projectStore";

/**
 * UIChatMessage[] + 설정 정보 → LLM API 전송용 ChatMessage[] 변환.
 * 시스템 프롬프트, 컨텍스트 길이 제한, RAG 컨텍스트 주입을 처리한다.
 */

import type { ChatMessage } from '../../shared/types/llm.types';
import type { UIChatMessage } from '../../shared/types/chat.types';
import type { ChatSettings } from '../../core/settings/settings.types';
import type { SystemPromptPreset } from '../../shared/types/settings.types';
import { t } from '../../shared/locales/helpers';
import { debugLogger } from '../../shared/debugLogger';
import { stripThinkTags } from '../../shared/utils/llmTextSanitizer';
import { estimateTokens } from '../../shared/utils/tokenEstimator';

export { estimateTokens };

/**
 * Gemini Explicit Caching 등 첨부 컨텍스트를 시스템 프롬프트 영역에 배치할지 판정합니다.
 */
export function shouldUseSystemAttachment(
	chat: Pick<ChatSettings, 'enablePromptCaching' | 'geminiExplicitCaching'>,
	providerType?: string,
): boolean {
	return (
		chat.enablePromptCaching !== false &&
		Boolean(chat.geminiExplicitCaching) &&
		providerType === 'google'
	);
}

/**
 * 프로젝트에 설정된 systemPromptId를 기반으로 실제 적용할 시스템 프롬프트 프리셋을 결정합니다.
 * - preferredId가 지정되어 있고 목록에 존재하면 해당 프리셋 반환
 * - 빈 문자열('' = 자동 선택)이거나 삭제된 ID이면 첫 번째 시스템 프롬프트로 폴백
 */
export function resolveActiveSystemPrompt(
	systemPrompts: SystemPromptPreset[] | undefined,
	preferredId?: string,
): SystemPromptPreset | undefined {
	if (!systemPrompts || systemPrompts.length === 0) return undefined;
	if (preferredId) {
		const matched = systemPrompts.find(p => p.id === preferredId);
		if (matched) return matched;
	}
	return systemPrompts[0];
}

const LANGUAGE_HINTS: Record<string, string> = {
	ko: 'Always respond in Korean (한국어).',
	en: 'Always respond in English.',
	ja: 'Always respond in Japanese (日本語).',
	zh: 'Always respond in Simplified Chinese (简体中文).',
	'zh-tw': 'Always respond in Traditional Chinese (繁體中文).',
	fr: 'Always respond in French (Français).',
	de: 'Always respond in German (Deutsch).',
	es: 'Always respond in Spanish (Español).',
	pt: 'Always respond in Portuguese (Português).',
	ru: 'Always respond in Russian (Русский).',
	it: 'Always respond in Italian (Italiano).',
};

/** 과거 턴과 중복 제외된 현재 턴 첨부의 탈락 복구용 폴백 정보 */
export interface DedupedAttachmentFallback {
	/** 해당 첨부가 인라인 주입된 과거 user 턴 ID */
	sourceTurnId: string;
	/** 폴백 주입할 첨부 컨텍스트 원문 */
	text: string;
}

export interface PromptBuilderOptions {
	chat: ChatSettings;
	/** 사용자가 명시적으로 첨부한 파일/폴더/선택영역 컨텍스트 (시스템 프롬프트 주입, 하위 호환/Gemini Explicit Caching용) */
	attachmentContext?: string;
	/** 과거 user 턴 ID별 첨부 컨텍스트 (해당 턴 user 메시지에 인라인 주입해 프리픽스 캐시 유지) */
	turnAttachmentContexts?: Record<string, string>;
	/** 현재 턴 첨부 컨텍스트 (마지막 user 메시지에 인라인 주입) */
	currentAttachmentContext?: string;
	/** 과거 턴과 중복 제외된 현재 턴 첨부 폴백 목록 (원본 턴 윈도우 탈락 시 현재 턴에 복구 주입) */
	dedupedCurrentAttachmentFallbacks?: DedupedAttachmentFallback[];
	/** 현재 턴에 사용자가 직접 지정한 일회성 스킬(`<active_skills>`) 본문 */
	explicitSkillsContext?: string;
	/** RAG 검색 결과 텍스트 (선택적) */
	ragContext?: string;
	/** 현재 세션의 요약본 (auto_summary 모드일 경우) */
	sessionSummary?: string;
	/** 요약이 완료된 메시지 ID (auto_summary 모드일 경우) */
	summaryUpToMessageId?: string;
	/** 치환될 활성 파일 경로 */
	activeFilePath?: string;
	/** 치환될 활성 파일 제목 (basename) */
	activeFileTitle?: string;
	/** 프로바이더별 토큰 추정 가중치 적용용 타입 */
	providerType?: string;
	/** 현재 요청 모델 ID (Gemini thoughtSignature 모델 일치 검증용) */
	modelId?: string;
}

/** 본문 없이 첨부/RAG 컨텍스트만 전달될 때 사용할 기본 질문 문구 */
const DEFAULT_EMPTY_CONTEXT_QUESTION = 'Please review, explain, or summarize the provided context.';

/** user 메시지 내 `<context>` + 질문 + `<instruction>` 블록을 일관된 형식으로 감쌉니다. */
function formatUserContextWrapper(contextBody: string, userQuestion: string): string {
	return `<context>\n${contextBody}\n</context>\n\nUser Question: ${userQuestion}\n\n<instruction>\nUse the provided context to address the user's request. Prioritize and accurately ground your response in the facts from the context where relevant. You may synthesize, explain, translate, or extrapolate as requested by the user. DO NOT repeat, regurgitate, or dump the raw context unless explicitly requested by the user.\n</instruction>`;
}

/** 세션 요약 블록을 시스템 프롬프트(및 messages[0]) 끝에 덧붙이고 갱신된 systemContent를 반환합니다. */
function appendSessionSummaryToSystem(
	messages: ChatMessage[],
	systemContent: string,
	sessionSummary: string,
): string {
	const summaryInstruction = `\n\n[이전 대화 요약]\n${sessionSummary}\n\n* 지시사항: 위의 대화 요약을 배경 지식으로 삼아 자연스럽게 대화의 문맥을 유지하세요.`;
	const nextSystemContent = systemContent + summaryInstruction;
	if (messages.length > 0 && messages[0].role === 'system') {
		messages[0].content = nextSystemContent;
	} else if (nextSystemContent) {
		messages.push({ role: 'system', content: nextSystemContent });
	}
	return nextSystemContent;
}

/** RAG 컨텍스트 문자열을 프롬프트 상한(20,000자) 내 청크 단위로 절단합니다. */
function truncateRagContextForPrompt(ragContext: string): string {
	// RAG 컨텍스트 길이 최적화 (예: 최대 20000자, 약 5000토큰 분량)
	const MAX_RAG_CHARS = 20000;
	if (ragContext.length <= MAX_RAG_CHARS) {
		return ragContext;
	}
	const chunks = /^\[\d+\] \(/.test(ragContext)
		? ragContext.split(/\n\n---\n\n(?=\[\d+\] \()/g)
		: ragContext.split('\n\n---\n\n');
	let currentLen = 0;
	const validChunks: string[] = [];
	for (const chunk of chunks) {
		if (currentLen + chunk.length > MAX_RAG_CHARS) {
			if (validChunks.length === 0) {
				validChunks.push(chunk.slice(0, MAX_RAG_CHARS));
			}
			validChunks.push('... (Context truncated due to length limits)');
			break;
		}
		validChunks.push(chunk);
		currentLen += chunk.length + 9; // 9 is length of separator
	}
	debugLogger.logWarn('rag', t('uiMessages.ragTooLong', { max: MAX_RAG_CHARS }) || `RAG context exceeded ${MAX_RAG_CHARS} chars`);
	return validChunks.join('\n\n---\n\n');
}

/** ChatMessage content(문자열 또는 멀티모달 배열)에서 텍스트만 추출합니다. */
function extractMessageSearchText(content: ChatMessage['content']): string {
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.filter((part): part is { type: 'text'; text: string } => part.type === 'text')
			.map((part) => part.text)
			.join('\n');
	}
	return '';
}

/** 대상 텍스트에 누락된 첨부 컨텍스트 블록을 병합합니다. */
function injectFallbackIntoText(text: string, block: string): string {
	const marker = '<context>\n';
	const idx = text.indexOf(marker);
	if (idx !== -1) {
		const insertPos = idx + marker.length;
		return `${text.slice(0, insertPos)}${block}\n\n---\n\n${text.slice(insertPos)}`;
	}
	return formatUserContextWrapper(block, text.trim() || DEFAULT_EMPTY_CONTEXT_QUESTION);
}

/**
 * 후속 토큰 예산 프루닝 등으로 과거 턴이 제거되어 중복 제외된 현재 턴 첨부 본문이
 * 전체 메시지 배열에서 사라진 경우 대상 user 메시지에 불변 방식으로 폴백 주입합니다.
 */
export function ensureDedupedAttachmentsPresent(
	messages: ChatMessage[],
	fallbacks: readonly DedupedAttachmentFallback[] | undefined,
	targetUserIdx?: number,
): ChatMessage[] {
	if (!fallbacks || fallbacks.length === 0 || messages.length === 0) {
		return messages;
	}

	let userIdx = -1;
	if (
		targetUserIdx !== undefined &&
		targetUserIdx >= 0 &&
		targetUserIdx < messages.length &&
		messages[targetUserIdx].role === 'user'
	) {
		userIdx = targetUserIdx;
	} else {
		for (let i = messages.length - 1; i >= 0; i--) {
			if (messages[i].role === 'user') {
				userIdx = i;
				break;
			}
		}
	}
	if (userIdx === -1) {
		return messages;
	}

	const allTexts = messages.map((m) => extractMessageSearchText(m.content));
	const missingTexts: string[] = [];
	const seenMissing = new Set<string>();
	for (const fb of fallbacks) {
		const trimmed = fb.text.trim();
		if (!trimmed || seenMissing.has(trimmed)) {
			continue;
		}
		if (!allTexts.some((t) => t.includes(trimmed))) {
			seenMissing.add(trimmed);
			missingTexts.push(trimmed);
		}
	}

	if (missingTexts.length === 0) {
		return messages;
	}

	const fallbackBlock = missingTexts.join('\n\n');
	const target = messages[userIdx];
	let updatedContent: ChatMessage['content'];
	if (typeof target.content === 'string') {
		updatedContent = injectFallbackIntoText(target.content, fallbackBlock);
	} else if (Array.isArray(target.content)) {
		const firstTextIdx = target.content.findIndex((part) => part.type === 'text');
		if (firstTextIdx !== -1) {
			updatedContent = target.content.map((part, idx) =>
				idx === firstTextIdx && part.type === 'text'
					? { ...part, text: injectFallbackIntoText(part.text, fallbackBlock) }
					: part,
			);
		} else {
			updatedContent = [
				{ type: 'text', text: formatUserContextWrapper(fallbackBlock, DEFAULT_EMPTY_CONTEXT_QUESTION) },
				...target.content,
			];
		}
	} else {
		return messages;
	}

	return messages.map((msg, idx) => (idx === userIdx ? { ...msg, content: updatedContent } : msg));
}

/**
 * UI 대화 기록 + 설정 → LLM API 메시지 배열 변환
 *
 * @param history  현재까지의 UI 메시지 (어시스턴트 placeholder 제외)
 * @param userText 방금 입력한 사용자 메시지
 */
export function buildMessages(
	history: UIChatMessage[],
	userText: string,
	opts: PromptBuilderOptions,
): ChatMessage[] {
	const { chat, attachmentContext, ragContext, sessionSummary, summaryUpToMessageId, providerType } = opts;

	// ── 1. 시스템 프롬프트 구성 ───────────────────────────────────────────────
	const project = getActiveProject();
	const activePreset = resolveActiveSystemPrompt(chat.systemPrompts, project?.systemPromptId);
	
	let systemContent = activePreset?.content || '';

	if (systemContent) {
		let dateStr: string;
		let timeStr: string;
		if (typeof window !== 'undefined' && typeof window.moment !== 'undefined') {
			const m = window.moment() as { format: (fmt: string) => string };
			dateStr = m.format('YYYY-MM-DD');
			timeStr = m.format('HH:mm');
		} else {
			const now = new Date();
			const yyyy = String(now.getFullYear());
			const mm = String(now.getMonth() + 1).padStart(2, '0');
			const dd = String(now.getDate()).padStart(2, '0');
			const hh = String(now.getHours()).padStart(2, '0');
			const min = String(now.getMinutes()).padStart(2, '0');
			dateStr = `${yyyy}-${mm}-${dd}`;
			timeStr = `${hh}:${min}`;
		}
		const activePathStr = opts.activeFilePath ?? 'No active file';
		const activeTitleStr = opts.activeFileTitle ?? 'No active file';

		systemContent = systemContent
			.replace(/\{\{date\}\}/g, () => dateStr)
			.replace(/\{\{time\}\}/g, () => timeStr)
			.replace(/\{\{activeFile\}\}/g, () => activePathStr)
			.replace(/\{\{title\}\}/g, () => activeTitleStr);
	}

	// 응답 언어 지정
	if (chat.responseLanguage !== 'auto') {
		const hint = LANGUAGE_HINTS[chat.responseLanguage];
		if (hint) systemContent = `${systemContent}\n\n${hint}`.trim();
	}

	// 읽기 모드 강제 안내 프롬프트 추가
	if (chat.agentExecutionMode === 'read') {
		const editModeLabel = t('settings.mcp.agentMode.editMode') || 'Edit Mode';
		systemContent = `${systemContent}\n\n[IMPORTANT STATUS]\nYou are currently in READ-ONLY mode. You cannot modify, delete, or execute any files or notes. If the user requests any modifying action, DO NOT say "I don't have the tool". Instead, politely inform them that they must click the "${editModeLabel}" toggle located at the bottom right to enable modifications.`.trim();
	}

	// 프롬프트 캐시 적중률 유지를 위해 attachmentContext(정적/반정적)를 시스템 프롬프트 영역에 배치하고,
	// 매 턴 변동되는 요약([이전 대화 요약]) 및 RAG 검색 결과는 뒤쪽에 배치합니다.
	const trimmedAttachmentContext = attachmentContext?.trim() ?? '';
	if (trimmedAttachmentContext) {
		const attachmentSection = `<context>\n${trimmedAttachmentContext}\n</context>\n\n<instruction>\nUse the provided context to address the user's request. Prioritize and accurately ground your response in the facts from the context where relevant. You may synthesize, explain, translate, or extrapolate as requested by the user. DO NOT repeat, regurgitate, or dump the raw context unless explicitly requested by the user.\n</instruction>`;
		systemContent = systemContent ? `${systemContent}\n\n${attachmentSection}` : attachmentSection;
	}

	const messages: ChatMessage[] = [];

	if (systemContent) {
		messages.push({ role: 'system', content: systemContent });
	}

	// ── 2. 대화 기억 제한 적용 ─────────────────────────────────────────────────
	// system 메시지 제외, user/assistant 교환만 필터
	const turns = history.filter(m => m.role !== 'system');

	let trimmedTurns: UIChatMessage[];
	const omittedAttachmentTurnIds = new Set<string>();

	/** user 메시지의 첨부 포함/제외 버전에 따른 렌더링 문자열을 계산합니다. */
	const formatHistoryUserContent = (
		turn: UIChatMessage,
		includeTurnAttachment: boolean,
	): { text: string; hasTurnAttachment: boolean } => {
		const turnAtt = includeTurnAttachment ? opts.turnAttachmentContexts?.[turn.id]?.trim() : undefined;
		if (turnAtt) {
			const effectiveQuestion = turn.content.trim() || DEFAULT_EMPTY_CONTEXT_QUESTION;
			return {
				text: formatUserContextWrapper(turnAtt, effectiveQuestion),
				hasTurnAttachment: true,
			};
		}
		if (turn.attachments && turn.attachments.length > 0) {
			const attNames = turn.attachments.map(a => a.name).filter(Boolean).join(', ');
			if (attNames) {
				return {
					text: `[Attachments: ${attNames}]\n${turn.content}`,
					hasTurnAttachment: false,
				};
			}
		}
		return { text: turn.content, hasTurnAttachment: false };
	};

	if (chat.memoryMethod === 'auto_summary') {
		// auto_summary 모드: summaryUpToMessageId 이후의 메시지만 포함
		if (summaryUpToMessageId) {
			const idx = turns.findIndex(m => m.id === summaryUpToMessageId);
			if (idx !== -1) {
				trimmedTurns = turns.slice(idx + 1);
			} else {
				trimmedTurns = turns;
			}
		} else {
			trimmedTurns = turns;
		}

		// 요약본이 있으면 시스템 프롬프트 맨 끝에 주입 (합성 요약 메시지와 중복되지 않도록 필터링)
		if (sessionSummary) {
			trimmedTurns = trimmedTurns.filter(m => !m.isContextSummary);
			systemContent = appendSessionSummaryToSystem(messages, systemContent, sessionSummary);
		}
	} else if (chat.memoryMethod === 'tokens') {
		// 토큰 기반: user + assistant 쌍 단위로 뒤에서부터 누적해 고아 assistant 및 직전 대화 증발을 방지
		let tokenCount = 0;
		const maxTokens = chat.maxContextTokens;
		const collected: UIChatMessage[] = [];
		let i = turns.length - 1;
		while (i >= 0) {
			const turn = turns[i];
			if (turn.role === 'assistant') {
				const assistantContent = stripThinkTags(turn.content);
				if (!assistantContent.trim()) {
					i--;
					continue;
				}
				// 바로 직전 메시지가 user가 아니면 고아 assistant를 채택하지 않고 건너뜀
				const prevIdx = i - 1;
				if (prevIdx < 0 || turns[prevIdx].role !== 'user') {
					i--;
					continue;
				}
				const userTurn = turns[prevIdx];
				const assistantTokens = estimateTokens(assistantContent, providerType);
				const userWithAtt = formatHistoryUserContent(userTurn, true);
				const pairTokens = estimateTokens(userWithAtt.text, providerType) + assistantTokens;
				if (tokenCount + pairTokens <= maxTokens) {
					tokenCount += pairTokens;
					collected.unshift(userTurn, turn);
					i -= 2;
					continue;
				}
				// 직전 턴(채택 0개)이 첨부 본문 때문에 한도를 넘는 경우 첨부를 제외한 본문만으로 쌍 보존 시도
				if (collected.length === 0 && userWithAtt.hasTurnAttachment) {
					const userWithoutAtt = formatHistoryUserContent(userTurn, false);
					const pairTokensNoAtt = estimateTokens(userWithoutAtt.text, providerType) + assistantTokens;
					if (tokenCount + pairTokensNoAtt <= maxTokens) {
						tokenCount += pairTokensNoAtt;
						omittedAttachmentTurnIds.add(userTurn.id);
						collected.unshift(userTurn, turn);
						i -= 2;
						continue;
					}
				}
				break;
			}

			// 대응 assistant가 없는 단독 user 턴(직전 에러/중단 등) 처리
			const userWithAtt = formatHistoryUserContent(turn, true);
			const userTokens = estimateTokens(userWithAtt.text, providerType);
			if (tokenCount + userTokens <= maxTokens) {
				tokenCount += userTokens;
				collected.unshift(turn);
				i--;
				continue;
			}
			if (collected.length === 0 && userWithAtt.hasTurnAttachment) {
				const userWithoutAtt = formatHistoryUserContent(turn, false);
				const userTokensNoAtt = estimateTokens(userWithoutAtt.text, providerType);
				if (tokenCount + userTokensNoAtt <= maxTokens) {
					tokenCount += userTokensNoAtt;
					omittedAttachmentTurnIds.add(turn.id);
					collected.unshift(turn);
					i--;
					continue;
				}
			}
			break;
		}
		// 안전망: tokens 모드에서 선두에 assistant가 남는 비정형 경계 케이스 제거
		while (collected.length > 0 && collected[0].role === 'assistant') {
			collected.shift();
		}
		trimmedTurns = collected;
	} else {
		// 턴 수 기반: 1턴 = user + assistant 1쌍
		const maxPairs = chat.contextWindowTurns;
		trimmedTurns = turns.slice(-maxPairs * 2);
	}

	// turns / tokens 모드에서도 수동 압축 등으로 생성된 sessionSummary가 있고,
	// 슬라이딩 윈도우(trimmedTurns) 내에 합성 요약 메시지(isContextSummary)가 포함되어 있지 않다면 시스템 프롬프트에 주입하여 맥락 유실 방지
	if (
		chat.memoryMethod !== 'auto_summary' &&
		sessionSummary &&
		!trimmedTurns.some(m => m.isContextSummary)
	) {
		appendSessionSummaryToSystem(messages, systemContent, sessionSummary);
	}

	// ── 3. 이전 대화 추가 ─────────────────────────────────────────────────────
	for (const m of trimmedTurns) {
		let content = m.content;
		// assistant 메시지의 경우 <think>/<thinking> 태그 내용 제거 (DeepSeek/Anthropic thinking 모델 에러 방지)
		if (m.role === 'assistant') {
			content = stripThinkTags(content);
			if (!content.trim()) continue;
		} else if (m.role === 'user') {
			const turnAtt = omittedAttachmentTurnIds.has(m.id)
				? undefined
				: opts.turnAttachmentContexts?.[m.id]?.trim();
			if (turnAtt) {
				// 현재 턴과 동일한 래퍼 포맷으로 고정 인라인 주입해 Turn 1 -> Turn 2 프리픽스 캐시를 유지한다
				const effectiveQuestion = content.trim() || DEFAULT_EMPTY_CONTEXT_QUESTION;
				content = formatUserContextWrapper(turnAtt, effectiveQuestion);
			} else if (m.attachments && m.attachments.length > 0) {
				const attNames = m.attachments.map(a => a.name).filter(Boolean).join(', ');
				if (attNames) {
					content = `[Attachments: ${attNames}]\n${content}`;
				}
			}
		}
		messages.push({
			role: m.role,
			content: content,
			...(m.role === 'assistant' &&
			providerType === 'google' &&
			m.thoughtSignature &&
			(!opts.modelId || !m.model || m.model === opts.modelId)
				? { thoughtSignature: m.thoughtSignature }
				: {}),
			...(m.role === 'assistant' &&
			providerType === 'deepseek' &&
			m.reasoningContent !== undefined &&
			(!opts.modelId || !m.model || m.model === opts.modelId)
				? { reasoningContent: m.reasoningContent }
				: {}),
		});
	}

	// ── 4. 현재 사용자 메시지 추가 (컨텍스트 병합) ─────────────────────────
	let finalUserText = userText;
	
	const optimizedRag = ragContext ? truncateRagContextForPrompt(ragContext) : ragContext;

	const trimmedRag = optimizedRag?.trim() ?? '';
	const rawCurrentAtt = opts.currentAttachmentContext?.trim() ?? '';
	const fallbackTexts: string[] = [];
	if (opts.dedupedCurrentAttachmentFallbacks && opts.dedupedCurrentAttachmentFallbacks.length > 0) {
		const keptTurnIds = new Set(
			trimmedTurns
				.filter((m) => !omittedAttachmentTurnIds.has(m.id))
				.map((m) => m.id),
		);
		const seenFallbacks = new Set<string>();
		for (const fb of opts.dedupedCurrentAttachmentFallbacks) {
			const trimmedFb = fb.text.trim();
			if (!trimmedFb || keptTurnIds.has(fb.sourceTurnId) || seenFallbacks.has(trimmedFb)) {
				continue;
			}
			if (rawCurrentAtt.includes(trimmedFb)) {
				continue;
			}
			seenFallbacks.add(trimmedFb);
			fallbackTexts.push(trimmedFb);
		}
	}
	const trimmedCurrentAtt = [...fallbackTexts, rawCurrentAtt].filter(Boolean).join('\n\n');
	const trimmedExplicitSkills = opts.explicitSkillsContext?.trim() ?? '';
	const combinedUserContext = [trimmedCurrentAtt, trimmedRag].filter(Boolean).join('\n\n---\n\n');
	if (combinedUserContext) {
		const effectiveUserText = userText.trim() || DEFAULT_EMPTY_CONTEXT_QUESTION;
		// 현재 턴 첨부(절단 없음)와 변동되는 RAG 컨텍스트를 마지막 User 메시지에 주입해 이전 프리픽스 캐시를 보호
		finalUserText = formatUserContextWrapper(combinedUserContext, effectiveUserText);
	} else if (trimmedAttachmentContext && !userText.trim()) {
		finalUserText = DEFAULT_EMPTY_CONTEXT_QUESTION;
	}

	if (trimmedExplicitSkills) {
		finalUserText = finalUserText
			? `${trimmedExplicitSkills}\n\n${finalUserText}`
			: trimmedExplicitSkills;
	}

	messages.push({ role: 'user', content: finalUserText });

	return messages;
}
