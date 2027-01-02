/**
 * E2E 테스트 전용 로컬 OpenAI 호환 Mock LLM/STT 서버.
 * - 외부 API 키나 네트워크 과금 없이 스트리밍(SSE), 비스트리밍(Chat Completions),
 *   멀티파트 음성 전사(/v1/audio/transcriptions)를 결정론적으로 에뮬레이션합니다.
 */

import http from 'node:http';

const AVAILABLE_MODELS = [
	'mock-model-a',
	'mock-model-b',
	'mock-model-c',
	'mock-model-d',
	'mock-slow',
	'mock-error',
];

function setCorsHeaders(res) {
	res.setHeader('Access-Control-Allow-Origin', '*');
	res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
	res.setHeader('Access-Control-Allow-Headers', '*');
}

function readRequestBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => resolve(Buffer.concat(chunks)));
		req.on('error', reject);
	});
}

function extractTextContent(content) {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
			.filter(Boolean)
			.join('\n');
	}
	return '';
}

/**
 * 프롬프트 패턴에 따라 결정론적인 응답 본문을 생성합니다.
 */
function buildDeterministicReply(model, messages) {
	const systemText = (messages || [])
		.filter((m) => m.role === 'system')
		.map((m) => extractTextContent(m.content))
		.join('\n');
	const userMessages = (messages || []).filter((m) => m.role === 'user');
	const lastUserText = userMessages.length > 0
		? extractTextContent(userMessages[userMessages.length - 1].content)
		: '';
	const combinedText = `${systemText}\n${lastUserText}`;

	// 1. Batch Studio: 프론트매터 생성 레시피
	if (combinedText.includes('return 1 to 3 relevant topic tags and a 1-sentence summary')) {
		return JSON.stringify({
			tags: ['e2e-alpha', 'knowledge-graph'],
			description: 'Automated E2E generated summary description.',
		});
	}

	// 2. Batch Studio: 요약 콜아웃 생성 레시피
	if (combinedText.includes('Summarize the following markdown note in 2 to 3 concise sentences')) {
		return 'This is a concise E2E generated summary callout for the note.';
	}

	// 3. Batch Studio: AI 폴더 자동 분류(ai-route)
	if (combinedText.includes('Classify the following markdown note into the SINGLE most appropriate folder')) {
		const listMatch = lastUserText.match(/Allowed Candidate Folders:\s*([\s\S]*?)\n\nNote Title:/);
		let firstCandidate = 'NONE';
		if (listMatch && listMatch[1]) {
			const candidates = listMatch[1]
				.split('\n')
				.map((line) => line.replace(/^\s*-\s*/, '').trim())
				.filter(Boolean);
			if (candidates.length > 0) {
				firstCandidate = candidates[0];
			}
		}
		return JSON.stringify({
			folder: firstCandidate,
			reason: 'Matched by E2E AI router',
		});
	}

	// 4. Orphan Notes: AI 문맥 링크 삽입 제안
	if (combinedText.includes('Insert the EXACT wikilink')) {
		const linkMatch = combinedText.match(/Insert the EXACT wikilink "(\[\[[^\]]+\]\])"/);
		const wikilink = linkMatch ? linkMatch[1] : '[[Target]]';
		const hostMatch = lastUserText.match(/Host Note Content:\s*([\s\S]*)$/);
		const hostLines = hostMatch
			? hostMatch[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
			: [];
		const anchorLine = hostLines[0] || '';
		const replacementLine = anchorLine
			? `${anchorLine} Related: ${wikilink}.`
			: `Related: ${wikilink}.`;
		return JSON.stringify({
			anchorLine,
			replacementLine,
			reason: 'Contextual link added by E2E AI',
		});
	}

	// 5. Batch Studio: Custom Prompt 레시피
	if (combinedText.includes('E2E_CUSTOM_RECIPE')) {
		const snippet = lastUserText.replace(/\s+/g, ' ').trim().slice(0, 80);
		return `Custom E2E Output: ${snippet}`;
	}

	// 5-1. Vault Health: 중복 노트 AI 병합 초안
	if (combinedText.includes('You are merging the markdown BODY of two overlapping Obsidian notes')) {
		return [
			'# Merged E2E Canonical Note',
			'',
			'Combined unique insights from DupAlpha and DupBeta.',
			'',
			'- Unique point preserved from primary and secondary notes.',
		].join('\n');
	}

	// 5-2. Vault Health: 주간 정원사 AI 리포트
	if (combinedText.includes('You are an Obsidian Vault Gardener assistant.')) {
		return [
			'---',
			'tags:',
			'  - gardener-report',
			'  - vault-health',
			'---',
			'# Weekly Vault Gardener Report',
			'',
			'## Vault Health Overview',
			'E2E diagnosis summary.',
			'',
			'## Quick Action Checklist',
			'- [ ] Review stale E2E tasks',
		].join('\n');
	}

	// 6. Voice-to-Note: 기본 3종 + 커스텀 템플릿 포맷팅
	if (systemText.includes('Output template: Custom Vault Markdown Template.')) {
		return [
			'## Custom Voice Summary',
			'- Synthesized via custom vault template for VoiceTargetLink.',
			'',
			'- [ ] Verify custom voice template E2E',
		].join('\n');
	}
	if (systemText.includes('Output template: Meeting / Lecture Notes.')) {
		return [
			'> [!summary] Summary',
			'> - E2E meeting summary point',
			'',
			'## Meeting Minutes',
			'- Discussed VoiceTargetLink architecture',
			'',
			'## Action Items',
			'- [ ] Verify E2E review bar',
		].join('\n');
	}
	if (systemText.includes('Output template: Clean Smart Note.')) {
		return [
			'> [!summary] Summary',
			'> - E2E clean note summary',
			'',
			'## Key Points',
			'- Discussed VoiceTargetLink in clean format.',
		].join('\n');
	}
	if (systemText.includes('Output template: Verbatim Cleanup.')) {
		return 'Hello from E2E voice recording discussing VoiceTargetLink.';
	}

	// 6-1. 에디터 인라인 자동완성 (Ghost Text E2E)
	if (
		systemText.includes('inline autocomplete AI for a markdown editor') &&
		lastUserText.includes('E2E_AUTOCOMPLETE_PREFIX')
	) {
		return ' completed ghost sentence.';
	}

	// 6-2. Source-to-Note 합성 / 재정리 패턴
	if (combinedText.includes('<untrusted_source')) {
		if (combinedText.includes('noticeably shorter')) {
			return [
				'## Concise E2E Summary',
				'- Tightened key insight from E2E source.',
			].join('\n');
		}
		if (combinedText.includes('E2E_CAPTURE_REFINE_TAG')) {
			return [
				'# Refined E2E Note (E2E_CAPTURE_REFINE_TAG)',
				'',
				'- Updated per custom refinement instruction.',
			].join('\n');
		}
		return [
			'# E2E Captured Note',
			'',
			'## Key Takeaways',
			'- Synthesized from E2E source fixture.',
			'- Cross-linked knowledge summary.',
		].join('\n');
	}

	// 6-3. ThinkBlock 추론 응답 패턴
	if (lastUserText.includes('E2E_THINK_BLOCK')) {
		return `<think>E2E reasoning step 1 -> step 2</think>\n[RESP:${model}] Reasoned answer for E2E_THINK_BLOCK`;
	}

	// 6-4. Deep Research: 플랜 분해 (JSON)
	if (systemText.includes('You are a careful research planner for a personal knowledge base')) {
		const countMatch = systemText.match(/3 to (\d+) distinct/);
		const targetCount = countMatch ? Math.max(3, Math.min(8, Number(countMatch[1]))) : 3;
		const topicMatch = lastUserText.match(/Research topic:\s*(.+)/);
		const topic = (topicMatch ? topicMatch[1] : 'E2E Research Topic').trim();
		const subQuestions = Array.from({ length: targetCount }, (_, i) => ({
			question: `${topic} — E2E Sub-question ${i + 1}`,
			vaultQuery: `${topic} concept ${i + 1}`,
			webQuery: `${topic} web query ${i + 1}`,
		}));
		return JSON.stringify({
			rationale: `Deterministic E2E plan decomposed into ${targetCount} sub-questions.`,
			subQuestions,
		});
	}

	// 6-5. Deep Research: 갭 분석 (JSON)
	if (systemText.includes('You are a strict research gap analyzer.')) {
		const topicMatch = lastUserText.match(/Topic:\s*(.+)/);
		const topic = (topicMatch ? topicMatch[1] : 'E2E Research Topic').trim();
		const subIdMatch = lastUserText.match(/^- (q\d+):/m);
		const subQuestionId = subIdMatch ? subIdMatch[1] : 'q1';
		const alreadyFollowedUp = lastUserText.includes('E2E_GAP_FOLLOWUP');
		return JSON.stringify({
			followUpQueries: alreadyFollowedUp
				? []
				: [
						{
							subQuestionId,
							vaultQuery: `${topic} E2E_GAP_FOLLOWUP`,
							webQuery: `${topic} E2E_GAP_FOLLOWUP`,
						},
					],
			knowledgeGaps: ['E2E Gap: longitudinal benchmark missing'],
		});
	}

	// 6-6. Deep Research: Pro 인사이트 추출 (상충/지식 빈틈 JSON)
	if (systemText.includes('Identify genuine potential contradictions/conflicts between sources')) {
		const titles = [];
		const titleRegex = /<untrusted_evidence[^>]*\btitle="([^"]+)"/g;
		let m;
		while ((m = titleRegex.exec(lastUserText)) !== null && titles.length < 2) {
			titles.push(m[1]);
		}
		const sourceA = titles[0] || 'Source A';
		const sourceB = titles[1] || 'Source B';
		return JSON.stringify({
			conflicts: [
				{
					claimA: 'Early benchmarks report rapid adoption.',
					sourceA,
					claimB: 'Field evaluations note integration overhead.',
					sourceB,
					summary: 'E2E detected conflict between sources.',
				},
			],
			knowledgeGaps: ['E2E Insight Gap: field validation pending'],
		});
	}

	// 6-7. Deep Research: Map-Reduce 배치 요약
	if (systemText.includes('Extract key facts, statistics, quotes, and disagreements relevant to the research topic')) {
		const ids = Array.from(lastUserText.matchAll(/<untrusted_evidence[^>]*\bid="(E\d+)"/g)).map((match) => match[1]);
		const uniqueIds = Array.from(new Set(ids));
		if (uniqueIds.length === 0) return '- Batch fact summary without evidence IDs.';
		return uniqueIds.map((id) => `- Batch fact grounded in [${id}].`).join('\n');
	}

	// 6-8. Deep Research: 최종 보고서 합성 (스트리밍 마크다운)
	if (systemText.includes('You are Lumina Deep Research, an expert evidence-grounded research writer.')) {
		const idMatches = [
			...Array.from(lastUserText.matchAll(/\bid="(E\d+)"/g)).map((match) => match[1]),
			...Array.from(lastUserText.matchAll(/\[(E\d+)\]/g)).map((match) => match[1]),
		];
		const uniqueIds = Array.from(new Set(idMatches));
		const firstId = uniqueIds[0] || 'E1';
		const secondId = uniqueIds[1] || firstId;
		const includeHallucination =
			lastUserText.includes('E2E_RESEARCH_PRO') || lastUserText.includes('E2E_HALLUCINATION');
		const isCustom = systemText.includes('Custom template structure:');
		const hasTimeline = systemText.includes('## Evolution Over Time');

		const sections = [
			'## Executive Summary',
			`Synthesized E2E research findings grounded in [${firstId}] and [${secondId}].${includeHallucination ? ' Unverified note [E999].' : ''}`,
			'',
			isCustom ? '## Custom E2E Section' : '## Key Findings',
			`- Primary evidence insight verified by [${firstId}].`,
			`- Secondary cross-check supported by [${secondId}].`,
		];
		if (hasTimeline) {
			sections.push('', '## Evolution Over Time', `- Perspectives evolved between [${firstId}] and [${secondId}].`);
		}
		return sections.join('\n');
	}

	// 6-9. Daily Note AI: 모닝 브리핑
	if (combinedText.includes('You are Lumina’s Morning Briefing assistant.')) {
		const linkMatch = combinedText.match(/### \[\[([^\]]+)\]\]/);
		const cite = linkMatch ? `[[${linkMatch[1]}]]` : '';
		return [
			'**Today Context**',
			`- E2E morning briefing grounded in recent notes${cite ? ` (${cite})` : ''}.`,
			'',
			'**Carry-over Tasks**',
			`- [ ] Follow up on E2E priority${cite ? ` (${cite})` : ''}`,
			'',
			'**Top 3 Priorities**',
			'1. Complete E2E verification',
		].join('\n');
	}

	// 6-10. Daily Note AI: 이브닝 랩업
	if (combinedText.includes('You are Lumina’s Evening Wrap-up assistant.')) {
		const linkMatch = combinedText.match(/### \[\[([^\]]+)\]\]/);
		const cite = linkMatch ? `[[${linkMatch[1]}]]` : '';
		return [
			'**Key Highlights**',
			`- E2E evening wrap-up synthesized${cite ? ` from ${cite}` : ''}.`,
			'',
			'**Tasks Summary**',
			'- Completed tasks reviewed and open items carried over.',
		].join('\n');
	}

	// 6-11. Daily Note AI: 주간·월간 회고 Map 청크 요약
	if (combinedText.includes('Summarize these daily notes (')) {
		const allowedMatch = combinedText.match(/Allowed basenames:\s*([^\n]+)/);
		const firstBase = allowedMatch?.[1]?.split(',')[0]?.replace(/\.$/, '').trim() || 'Daily';
		return `- E2E chunk summary citing [[${firstBase}]].`;
	}

	// 6-12. Daily Note AI: 주간·월간 회고 Reduce 최종 합성
	if (combinedText.includes('Create a structured periodic retrospective covering')) {
		const baseMatch = combinedText.match(/existing basenames:\s*([^\n]+)/);
		const firstBase = baseMatch?.[1]?.split(',')[0]?.replace(/\.$/, '').trim() || 'Daily';
		return [
			'## Key Accomplishments & Progress',
			`- E2E periodic rollup synthesized from [[${firstBase}]].`,
			'',
			'## Recurring Concerns & Blockers',
			'- No critical blockers observed in E2E run.',
			'',
			'## Carry-Over Tasks',
			'- [ ] Review next week priorities',
		].join('\n');
	}

	// 6-13. Daily Note AI: 회고 AI Memory 후보 JSON 추출
	if (
		combinedText.includes(
			'Extract up to 3 durable, recurring user goals, preferences, or long-term decisions from the periodic review below.',
		)
	) {
		return JSON.stringify({
			candidates: [
				{
					scope: 'global',
					content: 'E2E durable daily planning habit',
					reason: 'Repeated across daily notes',
				},
			],
		});
	}

	// 7. Split Chat / 일반 채팅 자동 제목 생성 (비스트리밍 제목 프롬프트)
	if (
		systemText.includes('You are a title generator') ||
		(/generate a short|concise title|title for this conversation|very short title in 3-5 words|대화 제목/i.test(combinedText) &&
			lastUserText.length < 1500)
	) {
		return 'E2E Comparison Title';
	}

	// 7-1. 컨텍스트 압축 (/compress -> summarizationHelper.ts)
	if (
		combinedText.includes('[Additional Conversation]') ||
		combinedText.includes('[추가 대화]')
	) {
		return 'E2E_COMPRESSED_SUMMARY: Key points from earlier turns preserved.';
	}

	// 7-2. 비-네이티브 텍스트 도구 호출 폴백 (textToolParser E2E 마커)
	const hasPriorTextToolCall = (messages || []).some(
		(m) => m?.role === 'assistant' && extractTextContent(m.content).includes('<lumina_tool_call>'),
	);
	let lastUserIdxForTextTool = -1;
	for (let i = (messages || []).length - 1; i >= 0; i--) {
		if (messages[i]?.role === 'user' && extractTextContent(messages[i].content).includes('E2E_TEXT_TOOL_READ:')) {
			lastUserIdxForTextTool = i;
			break;
		}
	}
	if (lastUserIdxForTextTool >= 0) {
		const triggerText = extractTextContent(messages[lastUserIdxForTextTool].content);
		const textToolMatch = triggerText.match(/E2E_TEXT_TOOL_READ:([^\s]+)/);
		if (textToolMatch) {
			if (!hasPriorTextToolCall) {
				return `<lumina_tool_call>\n${JSON.stringify({ name: 'read_note', arguments: { path: textToolMatch[1].trim() } })}\n</lumina_tool_call>`;
			}
			const tailMsg = messages[messages.length - 1];
			const toolOutSnippet = extractTextContent(tailMsg?.content).replace(/\s+/g, ' ').trim().slice(0, 140);
			return `[RESP:${model}] Text tool completed: ${toolOutSnippet}`;
		}
	}

	// 8. 도구 결과(role: 'tool') 후속 라운드 응답
	const lastMsg = Array.isArray(messages) && messages.length > 0 ? messages[messages.length - 1] : null;
	if (lastMsg && lastMsg.role === 'tool') {
		const toolSummary = extractTextContent(lastMsg.content).replace(/\s+/g, ' ').trim().slice(0, 140);
		return `[RESP:${model}] Tool completed: ${toolSummary}`;
	}

	// 9. Split Chat 일반 대화 응답 (RAG 컨텍스트 접두/접미가 붙어도 E2E 프롬프트 식별자 보존)
	const strippedUserText = lastUserText.replace(/<context>[\s\S]*?<\/context>/gi, '');
	const tailMatch = strippedUserText.match(/(?:사용자 질문|User (?:Question|Query|Message))\s*:\s*([\s\S]+)$/i);
	const promptSource = tailMatch ? tailMatch[1] : strippedUserText;
	const e2eTokenMatch = promptSource.match(/\b(E2E_[A-Z0-9_]+|MOBILE_SPLIT_E2E)\b/);
	const rawPromptPart = e2eTokenMatch ? e2eTokenMatch[1] : promptSource;
	const cleanPrompt = rawPromptPart.replace(/\s+/g, ' ').trim().slice(0, 80);
	return `[RESP:${model}] Answer for: ${cleanPrompt}`;
}

/**
 * E2E 전용 마커가 포함된 user 메시지에서 결정론적인 OpenAI tool_calls를 생성합니다.
 * - 단일 라운드 도구(메모리 등)는 마지막 메시지가 user일 때만 동작합니다.
 * - Agent Skills 2단계 마커(E2E_SKILL_AUTO_LOAD:<name>|RESOURCE:<path>)는
 *   1라운드 lumina_load_skill → 2라운드 lumina_read_skill_resource 순서로 동작합니다.
 */
function buildDeterministicToolCalls(messages, tools) {
	if (!Array.isArray(tools) || tools.length === 0) return null;
	if (!Array.isArray(messages) || messages.length === 0) return null;

	const availableToolNames = new Set(
		tools
			.map((t) => (t && typeof t === 'object' ? (t.function?.name || t.name) : ''))
			.filter(Boolean),
	);

	// 마지막 user 메시지 이후의 tool 응답 개수를 계산 (멀티 라운드 도구 호출 지원)
	let lastUserIdx = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.role === 'user') {
			lastUserIdx = i;
			break;
		}
	}
	if (lastUserIdx < 0) return null;

	const rawLastUserText = extractTextContent(messages[lastUserIdx].content);
	const lastUserText = rawLastUserText.replace(/<context>[\s\S]*?<\/context>/gi, '');
	const toolMsgsSinceUser = messages.slice(lastUserIdx + 1).filter((m) => m?.role === 'tool');

	// Agent Skills 온디맨드 로드 + 번들 리소스 읽기 마커
	const skillMatch = lastUserText.match(
		/E2E_SKILL_AUTO_LOAD:([a-zA-Z0-9._-]+)(?:\|RESOURCE:([^\s]+))?/,
	);
	if (skillMatch) {
		const skillName = skillMatch[1].trim();
		const resourcePath = skillMatch[2]?.trim() || '';

		if (toolMsgsSinceUser.length === 0 && availableToolNames.has('lumina_load_skill')) {
			return [{
				id: `call_skill_load_${Date.now()}`,
				type: 'function',
				function: {
					name: 'lumina_load_skill',
					arguments: JSON.stringify({ name: skillName }),
				},
			}];
		}
		if (
			toolMsgsSinceUser.length === 1 &&
			resourcePath &&
			availableToolNames.has('lumina_read_skill_resource')
		) {
			return [{
				id: `call_skill_res_${Date.now()}`,
				type: 'function',
				function: {
					name: 'lumina_read_skill_resource',
					arguments: JSON.stringify({ name: skillName, path: resourcePath }),
				},
			}];
		}
		return null;
	}

	const lastMsg = messages[messages.length - 1];
	if (!lastMsg || lastMsg.role !== 'user') return null;

	const text = lastUserText;

	const saveGlobal = text.match(/E2E_MEMORY_SAVE_GLOBAL:\s*(.+)/);
	if (saveGlobal && availableToolNames.has('lumina_save_memory')) {
		return [{
			id: `call_mem_save_g_${Date.now()}`,
			type: 'function',
			function: {
				name: 'lumina_save_memory',
				arguments: JSON.stringify({ scope: 'global', content: saveGlobal[1].trim() }),
			},
		}];
	}

	const saveProject = text.match(/E2E_MEMORY_SAVE_PROJECT:\s*(.+)/);
	if (saveProject && availableToolNames.has('lumina_save_memory')) {
		return [{
			id: `call_mem_save_p_${Date.now()}`,
			type: 'function',
			function: {
				name: 'lumina_save_memory',
				arguments: JSON.stringify({ scope: 'project', content: saveProject[1].trim() }),
			},
		}];
	}

	const updateGlobal = text.match(/E2E_MEMORY_UPDATE_GLOBAL:\s*([A-Za-z0-9_-]+)\s*\|\s*(.+)/);
	if (updateGlobal && availableToolNames.has('lumina_update_memory')) {
		return [{
			id: `call_mem_upd_g_${Date.now()}`,
			type: 'function',
			function: {
				name: 'lumina_update_memory',
				arguments: JSON.stringify({
					scope: 'global',
					id: updateGlobal[1].trim(),
					content: updateGlobal[2].trim(),
				}),
			},
		}];
	}

	const deleteGlobal = text.match(/E2E_MEMORY_DELETE_GLOBAL:\s*([A-Za-z0-9_-]+)/);
	if (deleteGlobal && availableToolNames.has('lumina_delete_memory')) {
		return [{
			id: `call_mem_del_g_${Date.now()}`,
			type: 'function',
			function: {
				name: 'lumina_delete_memory',
				arguments: JSON.stringify({ scope: 'global', id: deleteGlobal[1].trim() }),
			},
		}];
	}

	// E2E 웹 검색 마커 (단일 라운드 lumina_web_search 호출)
	const webSearchMatch = lastUserText.match(/E2E_WEB_SEARCH:\s*(.+)/);
	if (webSearchMatch && toolMsgsSinceUser.length === 0 && availableToolNames.has('lumina_web_search')) {
		return [{
			id: `call_web_search_${Date.now()}`,
			type: 'function',
			function: {
				name: 'lumina_web_search',
				arguments: JSON.stringify({ query: webSearchMatch[1].trim(), max_results: 3 }),
			},
		}];
	}

	// E2E 일반 MCP 에이전트 루프 마커 (단일 라운드 read_note 호출)
	const mcpLoopReadMatch = lastUserText.match(/E2E_MCP_LOOP_READ:([^\s]+)/);
	if (mcpLoopReadMatch && toolMsgsSinceUser.length === 0 && availableToolNames.has('read_note')) {
		return [{
			id: `call_mcp_read_${Date.now()}`,
			type: 'function',
			function: {
				name: 'read_note',
				arguments: JSON.stringify({ path: mcpLoopReadMatch[1].trim() }),
			},
		}];
	}

	return null;
}

/**
 * 멀티파트 폼 데이터에서 텍스트 필드와 파일 메타데이터를 추출합니다.
 */
function parseMultipartSummary(rawBuffer, contentType) {
	const boundaryMatch = (contentType || '').match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
	const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2]) : '';
	const rawText = rawBuffer.toString('latin1');

	const extractField = (fieldName) => {
		const re = new RegExp(`name="${fieldName}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`, 'i');
		const m = rawText.match(re);
		return m ? Buffer.from(m[1], 'latin1').toString('utf8').trim() : '';
	};

	const filenameMatch = rawText.match(/name="file";\s*filename="([^"]*)"/i);
	return {
		boundary,
		model: extractField('model'),
		responseFormat: extractField('response_format'),
		language: extractField('language'),
		prompt: extractField('prompt'),
		filename: filenameMatch ? filenameMatch[1] : '',
		byteLength: rawBuffer.length,
	};
}

/**
 * 로컬 OpenAI-compatible Mock HTTP 서버를 시작합니다.
 */
export async function startMockOpenAiServer() {
	const chatRequests = [];
	const anthropicRequests = [];
	const googleRequests = [];
	const sttRequests = [];
	const searchRequests = [];
	const failOnceModels = new Map();
	const rateLimitOnceModels = new Set();
	const malformedJsonOnceModels = new Set();
	const dropMidStreamOnceModels = new Set();
	const rejectParamOnceModels = new Map();
	let batchDelayMs = 0;
	let searchMode = 'ok';
	let searchDelayMs = 2000;
	let researchSearchSeq = 0;

	const server = http.createServer(async (req, res) => {
		setCorsHeaders(res);

		if (req.method === 'OPTIONS') {
			res.writeHead(204);
			res.end();
			return;
		}

		const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
		const pathname = reqUrl.pathname;

		// 0. SearXNG 호환 웹 검색 엔드포인트 (GET /search)
		if (req.method === 'GET' && pathname === '/search') {
			const query = (reqUrl.searchParams.get('q') || '').trim();
			const format = (reqUrl.searchParams.get('format') || '').trim();
			searchRequests.push({ query, format, mode: searchMode, timestamp: Date.now() });

			if (searchMode === 'error') {
				res.writeHead(500, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: 'Injected SearXNG 500 error' }));
				return;
			}
			if (searchMode === 'forbidden') {
				res.writeHead(403, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: 'JSON format disabled (403)' }));
				return;
			}
			if (searchMode === 'timeout') {
				await new Promise((r) => setTimeout(r, searchDelayMs));
				if (!res.destroyed) {
					res.socket?.destroy();
					res.destroy();
				}
				return;
			}

			if (searchMode === 'research') {
				researchSearchSeq += 1;
				const seq = researchSearchSeq;
				const shortQ = query.slice(0, 30);
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({
					query,
					results: [
						{
							title: `E2E Research Web A ${seq} (${shortQ})`,
							url: `https://e2e-r${seq}a.local/article-${seq}`,
							content: `Deterministic E2E research web evidence A for ${query}.`,
						},
						{
							title: `E2E Research Web B ${seq} (${shortQ})`,
							url: `https://e2e-r${seq}b.local/article-${seq}`,
							content: `Deterministic E2E research web evidence B for ${query}.`,
						},
					],
				}));
				return;
			}

			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				query,
				results: [
					{
						title: `Mock Result 1 for ${query}`,
						url: 'https://example.com/e2e-1',
						content: `E2E web search snippet 1 about ${query}.`,
					},
					{
						title: `Mock Result 2 for ${query}`,
						url: 'https://example.com/e2e-2',
						content: `E2E web search snippet 2 about ${query}.`,
					},
				],
			}));
			return;
		}

		// 1. 모델 목록 조회
		if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				object: 'list',
				data: AVAILABLE_MODELS.map((id) => ({ id, object: 'model', owned_by: 'e2e-mock' })),
			}));
			return;
		}

		// 2. Chat Completions (스트리밍 SSE & 비스트리밍 JSON)
		if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
			let bodyJson = {};
			try {
				const raw = await readRequestBody(req);
				bodyJson = JSON.parse(raw.toString('utf8') || '{}');
			} catch {
				res.writeHead(400, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
				return;
			}

			const model = typeof bodyJson.model === 'string' ? bodyJson.model : 'mock-model-a';
			const messages = Array.isArray(bodyJson.messages) ? bodyJson.messages : [];
			const stream = Boolean(bodyJson.stream);
			let responseClosed = false;
			res.on('close', () => {
				responseClosed = true;
			});

			chatRequests.push({
				model,
				messages,
				tools: Array.isArray(bodyJson.tools) ? bodyJson.tools : undefined,
				temperature: bodyJson.temperature,
				reasoning_effort: bodyJson.reasoning_effort,
				top_p: bodyJson.top_p,
				stream,
				timestamp: Date.now(),
			});

			// 단발성 미지원 파라미터 거부 (param-rejection 자동 제거 재시도 검증용)
			if (rejectParamOnceModels.has(model)) {
				const paramName = rejectParamOnceModels.get(model);
				if (paramName && bodyJson[paramName] !== undefined) {
					rejectParamOnceModels.delete(model);
					res.writeHead(400, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({
						error: {
							message: `Unsupported parameter: '${paramName}'`,
							param: paramName,
							type: 'invalid_request_error',
						},
					}));
					return;
				}
			}

			// 단발성 HTTP 429 Rate Limit 주입 확인
			if (rateLimitOnceModels.has(model)) {
				rateLimitOnceModels.delete(model);
				res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
				res.end(JSON.stringify({
					error: { message: `HTTP 429 Too Many Requests (injected for ${model})`, type: 'rate_limit_error' },
				}));
				return;
			}

			// 단발성 실패 주입 확인
			if (failOnceModels.has(model)) {
				const statusCode = failOnceModels.get(model) ?? 500;
				failOnceModels.delete(model);
				res.writeHead(statusCode, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({
					error: { message: `Injected ${statusCode} error for ${model}`, type: 'mock_error' },
				}));
				return;
			}

			// 단발성 스트림 중간 TCP 강제 절단 (네트워크 단절 복구 테스트용)
			if (stream && dropMidStreamOnceModels.has(model)) {
				dropMidStreamOnceModels.delete(model);
				res.writeHead(200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
					Connection: 'keep-alive',
				});
				res.write(`data: ${JSON.stringify({
					id: `chatcmpl-${model}-drop`,
					object: 'chat.completion.chunk',
					model,
					choices: [{ index: 0, delta: { content: 'partial-before-drop ' }, finish_reason: null }],
				})}\n\n`);
				await new Promise((r) => setTimeout(r, 30));
				res.socket?.destroy();
				res.destroy();
				return;
			}

			// slow 모델 스트리밍 (개별 슬롯 중단 테스트용)
			if (model === 'mock-slow' && stream) {
				res.writeHead(200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
					Connection: 'keep-alive',
				});
				let count = 0;
				const sendTick = () => {
					if (responseClosed || res.writableEnded) return;
					count++;
					const chunk = {
						id: 'chatcmpl-mock-slow',
						object: 'chat.completion.chunk',
						model,
						choices: [{ index: 0, delta: { content: `slow-${count} ` }, finish_reason: null }],
					};
					res.write(`data: ${JSON.stringify(chunk)}\n\n`);
					if (count >= 30) {
						clearInterval(timer);
						res.write(`data: ${JSON.stringify({
							id: 'chatcmpl-mock-slow',
							object: 'chat.completion.chunk',
							model,
							choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
							usage: { prompt_tokens: 10, completion_tokens: count, total_tokens: 10 + count },
						})}\n\n`);
						res.write('data: [DONE]\n\n');
						res.end();
					}
				};
				const timer = setInterval(sendTick, 250);
				sendTick();
				res.on('close', () => {
					clearInterval(timer);
				});
				return;
			}

			const toolCalls = buildDeterministicToolCalls(messages, bodyJson.tools);
			if (toolCalls && toolCalls.length > 0) {
				if (stream) {
					res.writeHead(200, {
						'Content-Type': 'text/event-stream; charset=utf-8',
						'Cache-Control': 'no-cache',
						Connection: 'keep-alive',
					});
					const indexedCalls = toolCalls.map((tc, index) => ({
						index,
						id: tc.id,
						type: 'function',
						function: {
							name: tc.function.name,
							arguments: tc.function.arguments,
						},
					}));
					res.write(`data: ${JSON.stringify({
						id: `chatcmpl-${model}-tc`,
						object: 'chat.completion.chunk',
						model,
						choices: [{ index: 0, delta: { role: 'assistant', tool_calls: indexedCalls }, finish_reason: null }],
					})}\n\n`);
					res.write(`data: ${JSON.stringify({
						id: `chatcmpl-${model}-tc`,
						object: 'chat.completion.chunk',
						model,
						choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
						usage: { prompt_tokens: 24, completion_tokens: 16, total_tokens: 40 },
					})}\n\n`);
					res.write('data: [DONE]\n\n');
					res.end();
					return;
				}

				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({
					id: `chatcmpl-${model}-tc`,
					object: 'chat.completion',
					model,
					choices: [{
						index: 0,
						message: { role: 'assistant', content: null, tool_calls: toolCalls },
						finish_reason: 'tool_calls',
					}],
					usage: { prompt_tokens: 24, completion_tokens: 16, total_tokens: 40 },
				}));
				return;
			}

			const replyText = malformedJsonOnceModels.has(model)
				? (malformedJsonOnceModels.delete(model), 'MALFORMED_NON_JSON_RESPONSE_FOR_E2E')
				: buildDeterministicReply(model, messages);

			if (stream) {
				// model-a는 빠르게, model-b/c/d는 약간의 지연을 두어 fastest 배지가 결정론적으로 나오게 함
				const initialDelay = model === 'mock-model-a' ? 20 : 120;
				await new Promise((r) => setTimeout(r, initialDelay));
				if (responseClosed || res.writableEnded) return;

				res.writeHead(200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
					Connection: 'keep-alive',
				});

				const partLen = Math.max(1, Math.ceil(replyText.length / 3));
				const parts = [
					replyText.slice(0, partLen),
					replyText.slice(partLen, partLen * 2),
					replyText.slice(partLen * 2),
				].filter((p) => p.length > 0);

				for (const part of parts) {
					if (responseClosed || res.writableEnded) return;
					res.write(`data: ${JSON.stringify({
						id: `chatcmpl-${model}`,
						object: 'chat.completion.chunk',
						model,
						choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
					})}\n\n`);
					await new Promise((r) => setTimeout(r, 15));
				}

				if (!responseClosed && !res.writableEnded) {
					res.write(`data: ${JSON.stringify({
						id: `chatcmpl-${model}`,
						object: 'chat.completion.chunk',
						model,
						choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
						usage: { prompt_tokens: 24, completion_tokens: 18, total_tokens: 42 },
					})}\n\n`);
					res.write('data: [DONE]\n\n');
					res.end();
				}
				return;
			}

			// 비스트리밍 JSON 응답 (Batch / Voice 포맷팅)
			if (batchDelayMs > 0) {
				await new Promise((r) => setTimeout(r, batchDelayMs));
			}

			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				id: `chatcmpl-${model}`,
				object: 'chat.completion',
				model,
				choices: [{
					index: 0,
					message: { role: 'assistant', content: replyText },
					finish_reason: 'stop',
				}],
				usage: { prompt_tokens: 24, completion_tokens: 18, total_tokens: 42 },
			}));
			return;
		}

		// 3. 음성 전사 (OpenAI Audio Transcriptions API)
		if (req.method === 'POST' && (pathname === '/v1/audio/transcriptions' || pathname === '/audio/transcriptions')) {
			const rawBuffer = await readRequestBody(req);
			const summary = parseMultipartSummary(rawBuffer, req.headers['content-type'] || '');
			sttRequests.push({
				...summary,
				timestamp: Date.now(),
			});

			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				text: 'Hello from E2E voice recording discussing VoiceTargetLink.',
				duration: 4.2,
				segments: [
					{ start: 0.0, end: 2.1, text: 'Hello from E2E voice recording' },
					{ start: 2.1, end: 4.2, text: 'discussing VoiceTargetLink.' },
				],
			}));
			return;
		}

		// 4. Anthropic Messages API (POST /v1/messages)
		if (req.method === 'POST' && pathname === '/v1/messages') {
			const rawBuffer = await readRequestBody(req);
			let body = {};
			try {
				body = JSON.parse(rawBuffer.toString('utf8'));
			} catch {
				res.writeHead(400, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Invalid JSON body' } }));
				return;
			}
			const model = body.model || 'claude-sonnet-4-6';
			const stream = Boolean(body.stream);
			const messages = Array.isArray(body.messages) ? body.messages : [];
			anthropicRequests.push({
				model,
				stream,
				hasApiKey: Boolean(req.headers['x-api-key']),
				anthropicVersion: String(req.headers['anthropic-version'] || ''),
				messages,
				timestamp: Date.now(),
			});
			const userMsgs = messages.filter((m) => m.role === 'user');
			const lastUser = userMsgs.length > 0 ? extractTextContent(userMsgs[userMsgs.length - 1].content) : '';
			const replyText = `Anthropic Mock Reply (${model}): ${lastUser.slice(0, 60)}`;

			if (stream) {
				res.writeHead(200, {
					'Content-Type': 'text/event-stream; charset=utf-8',
					'Cache-Control': 'no-cache',
					Connection: 'keep-alive',
				});
				const splitIdx = Math.max(1, Math.ceil(replyText.length / 2));
				const parts = [replyText.slice(0, splitIdx), replyText.slice(splitIdx)].filter((p) => p.length > 0);
				res.write(`event: message_start\ndata: ${JSON.stringify({
					type: 'message_start',
					message: {
						id: 'msg_e2e',
						type: 'message',
						role: 'assistant',
						model,
						content: [],
						usage: { input_tokens: 18, output_tokens: 0 },
					},
				})}\n\n`);
				res.write(`event: content_block_start\ndata: ${JSON.stringify({
					type: 'content_block_start',
					index: 0,
					content_block: { type: 'text', text: '' },
				})}\n\n`);
				for (const part of parts) {
					res.write(`event: content_block_delta\ndata: ${JSON.stringify({
						type: 'content_block_delta',
						index: 0,
						delta: { type: 'text_delta', text: part },
					})}\n\n`);
					await new Promise((r) => setTimeout(r, 15));
				}
				res.write(`event: content_block_stop\ndata: ${JSON.stringify({
					type: 'content_block_stop',
					index: 0,
				})}\n\n`);
				res.write(`event: message_delta\ndata: ${JSON.stringify({
					type: 'message_delta',
					delta: { stop_reason: 'end_turn' },
					usage: { output_tokens: 12 },
				})}\n\n`);
				res.write(`event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
				res.end();
				return;
			}

			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				id: 'msg_e2e',
				type: 'message',
				role: 'assistant',
				model,
				content: [{ type: 'text', text: replyText }],
				stop_reason: 'end_turn',
				usage: { input_tokens: 18, output_tokens: 12 },
			}));
			return;
		}

		// 5. Google Gemini API (POST /v1beta/models/:model:(streamGenerateContent|generateContent))
		const geminiMatch = pathname.match(/^\/v1beta\/models\/([^:]+):(streamGenerateContent|generateContent)$/);
		if (req.method === 'POST' && geminiMatch) {
			const rawBuffer = await readRequestBody(req);
			let body = {};
			try {
				body = JSON.parse(rawBuffer.toString('utf8'));
			} catch {
				res.writeHead(400, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: { message: 'Invalid JSON body' } }));
				return;
			}
			const model = decodeURIComponent(geminiMatch[1]);
			const method = geminiMatch[2];
			const contents = Array.isArray(body.contents) ? body.contents : [];
			googleRequests.push({
				model,
				method,
				hasApiKey: Boolean(req.headers['x-goog-api-key']),
				contents,
				timestamp: Date.now(),
			});
			const userContents = contents.filter((c) => c?.role === 'user');
			const lastContent = userContents.length > 0 ? userContents[userContents.length - 1] : null;
			const lastUser = Array.isArray(lastContent?.parts)
				? lastContent.parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n')
				: '';
			const replyText = `Gemini Mock Reply (${model}): ${lastUser.slice(0, 60)}`;

			if (method === 'streamGenerateContent') {
				res.writeHead(200, {
					'Content-Type': 'application/json; charset=utf-8',
					'Cache-Control': 'no-cache',
				});
				const splitIdx = Math.max(1, Math.ceil(replyText.length / 2));
				const part1 = replyText.slice(0, splitIdx);
				const part2 = replyText.slice(splitIdx);
				res.write('[');
				res.write(JSON.stringify({
					candidates: [{ content: { role: 'model', parts: [{ text: part1 }] } }],
				}));
				await new Promise((r) => setTimeout(r, 15));
				res.write(',\n');
				res.write(JSON.stringify({
					candidates: [{ content: { role: 'model', parts: [{ text: part2 }] }, finishReason: 'STOP' }],
					usageMetadata: { promptTokenCount: 16, candidatesTokenCount: 10, totalTokenCount: 26 },
				}));
				res.write(']');
				res.end();
				return;
			}

			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				candidates: [{ content: { role: 'model', parts: [{ text: replyText }] }, finishReason: 'STOP' }],
				usageMetadata: { promptTokenCount: 16, candidatesTokenCount: 10, totalTokenCount: 26 },
			}));
			return;
		}

		// 6. Tavily Search API (POST /search)
		if (req.method === 'POST' && pathname === '/search') {
			const rawBuffer = await readRequestBody(req);
			let body = {};
			try {
				body = JSON.parse(rawBuffer.toString('utf8'));
			} catch {
				res.writeHead(400, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: 'Invalid JSON body' }));
				return;
			}
			const query = String(body.query || '').trim();
			const includeRawContent = Boolean(body.include_raw_content);
			searchRequests.push({
				provider: 'tavily',
				query,
				hasAuthHeader: Boolean(req.headers.authorization),
				includeRawContent,
				timestamp: Date.now(),
			});
			if (searchMode === 'error') {
				res.writeHead(503, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: 'Injected Tavily 503 error' }));
				return;
			}
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				results: [
					{
						title: `Tavily E2E Result: ${query}`,
						url: 'https://tavily.example.com/e2e',
						content: `Tavily deterministic snippet for ${query}.`,
						...(includeRawContent ? { raw_content: `Tavily raw body for ${query}.` } : {}),
					},
				],
			}));
			return;
		}

		// 7. Brave LLM Context API (GET /res/v1/llm/context)
		if (req.method === 'GET' && pathname === '/res/v1/llm/context') {
			const query = (reqUrl.searchParams.get('q') || '').trim();
			searchRequests.push({
				provider: 'brave',
				query,
				hasTokenHeader: Boolean(req.headers['x-subscription-token']),
				timestamp: Date.now(),
			});
			if (searchMode === 'error') {
				res.writeHead(503, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ error: 'Injected Brave 503 error' }));
				return;
			}
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				grounding: {
					generic: [
						{
							title: `Brave E2E Result: ${query}`,
							url: 'https://brave.example.com/e2e',
							snippets: [`Brave deterministic snippet for ${query}.`],
						},
					],
				},
			}));
			return;
		}

		res.writeHead(404, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ error: { message: `Not found: ${pathname}` } }));
	});

	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});

	const addr = server.address();
	const port = typeof addr === 'object' && addr ? addr.port : 0;
	const baseUrl = `http://127.0.0.1:${port}`;
	const url = `${baseUrl}/v1`;

	return {
		baseUrl,
		url,
		port,
		availableModels: [...AVAILABLE_MODELS],
		getChatRequests: () => chatRequests.map((r) => ({ ...r })),
		getAnthropicRequests: () => anthropicRequests.map((r) => ({ ...r })),
		getGoogleRequests: () => googleRequests.map((r) => ({ ...r })),
		getSttRequests: () => sttRequests.map((r) => ({ ...r })),
		getSearchRequests: () => searchRequests.map((r) => ({ ...r })),
		clearRequests: () => {
			chatRequests.length = 0;
			anthropicRequests.length = 0;
			googleRequests.length = 0;
			sttRequests.length = 0;
			searchRequests.length = 0;
		},
		// 실패/지연/검색 모드 주입 상태를 일괄 초기화합니다.
		resetInjections: () => {
			failOnceModels.clear();
			rateLimitOnceModels.clear();
			malformedJsonOnceModels.clear();
			dropMidStreamOnceModels.clear();
			rejectParamOnceModels.clear();
			batchDelayMs = 0;
			searchMode = 'ok';
			searchDelayMs = 2000;
			researchSearchSeq = 0;
		},
		setFailOnce: (modelId, status = 500) => {
			failOnceModels.set(modelId, status);
		},
		setRateLimitOnce: (modelId) => {
			rateLimitOnceModels.add(modelId);
		},
		setMalformedJsonOnce: (modelId) => {
			malformedJsonOnceModels.add(modelId);
		},
		setDropMidStreamOnce: (modelId) => {
			dropMidStreamOnceModels.add(modelId);
		},
		setRejectParamOnce: (modelId, paramName) => {
			if (modelId && paramName) {
				rejectParamOnceModels.set(modelId, paramName);
			}
		},
		setSearchMode: (mode, opts = {}) => {
			searchMode = mode || 'ok';
			if (typeof opts.delayMs === 'number') {
				searchDelayMs = Math.max(0, opts.delayMs);
			}
		},
		setBatchDelayMs: (ms) => {
			batchDelayMs = Math.max(0, Number(ms) || 0);
		},
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections?.();
			}),
	};
}
