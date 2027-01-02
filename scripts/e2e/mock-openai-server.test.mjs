/**
 * 로컬 OpenAI-compatible Mock 서버 단위 테스트 (node:test).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockOpenAiServer } from './mock-openai-server.mjs';

function parseSseContent(rawSse) {
	let out = '';
	for (const line of rawSse.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed.startsWith('data:')) continue;
		const payload = trimmed.slice(5).trim();
		if (payload === '[DONE]') continue;
		try {
			const obj = JSON.parse(payload);
			const delta = obj?.choices?.[0]?.delta?.content;
			if (typeof delta === 'string') out += delta;
		} catch {}
	}
	return out;
}

test('Mock OpenAI server handles models, SSE streaming, failOnce, recipes, slow abort, and STT multipart', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(async () => {
		await mock.close();
	});

	// 1. /v1/models
	const modelsRes = await fetch(`${mock.url}/models`);
	assert.equal(modelsRes.status, 200);
	const modelsJson = await modelsRes.json();
	assert.ok(Array.isArray(modelsJson.data));
	assert.ok(modelsJson.data.some((m) => m.id === 'mock-model-a'));
	assert.ok(modelsJson.data.some((m) => m.id === 'mock-slow'));

	// 2. SSE 스트리밍 + temperature 로그 확인
	const sseRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			temperature: 1.5,
			stream: true,
			messages: [{ role: 'user', content: 'Explain quantum mechanics' }],
		}),
	});
	assert.equal(sseRes.status, 200);
	const sseText = await sseRes.text();
	assert.ok(sseText.includes('data: [DONE]'));
	assert.ok(parseSseContent(sseText).includes('[RESP:mock-model-a]'));
	const reqsAfterSse = mock.getChatRequests();
	assert.equal(reqsAfterSse.length, 1);
	assert.equal(reqsAfterSse[0].temperature, 1.5);

	// 3. failOnce: 첫 요청 500 -> 재시도 200
	mock.setFailOnce('mock-error');
	const failRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-error',
			stream: true,
			messages: [{ role: 'user', content: 'Retry test' }],
		}),
	});
	assert.equal(failRes.status, 500);

	const retryRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-error',
			stream: true,
			messages: [{ role: 'user', content: 'Retry test' }],
		}),
	});
	assert.equal(retryRes.status, 200);
	const retryText = await retryRes.text();
	assert.ok(parseSseContent(retryText).includes('[RESP:mock-error]'));

	// 3-1. setFailOnce 커스텀 상태 코드(403) -> 재시도 200
	mock.setFailOnce('mock-error', 403);
	const fail403Res = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-error',
			stream: true,
			messages: [{ role: 'user', content: 'Retry 403 test' }],
		}),
	});
	assert.equal(fail403Res.status, 403);
	const retry403Res = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-error',
			stream: true,
			messages: [{ role: 'user', content: 'Retry 403 test' }],
		}),
	});
	assert.equal(retry403Res.status, 200);

	// 4. 비스트리밍 레시피 분기 (Frontmatter, Summary, AI Route, Orphan AI Link, Voice Meeting)
	const fmRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: 'Analyze the following markdown document and return 1 to 3 relevant topic tags and a 1-sentence summary in JSON format.',
			}],
		}),
	});
	const fmJson = await fmRes.json();
	const fmParsed = JSON.parse(fmJson.choices[0].message.content);
	assert.deepEqual(fmParsed.tags, ['e2e-alpha', 'knowledge-graph']);

	const routeRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: 'Classify the following markdown note into the SINGLE most appropriate folder.\nAllowed Candidate Folders:\n- FolderAlpha\n- FolderBeta\n\nNote Title: Test',
			}],
		}),
	});
	const routeJson = await routeRes.json();
	const routeParsed = JSON.parse(routeJson.choices[0].message.content);
	assert.equal(routeParsed.folder, 'FolderAlpha');

	const orphanRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: 'Insert the EXACT wikilink "[[HubNote]]" naturally.\nHost Note Content:\nThis line talks about Quantum.',
			}],
		}),
	});
	const orphanJson = await orphanRes.json();
	const orphanParsed = JSON.parse(orphanJson.choices[0].message.content);
	assert.equal(orphanParsed.anchorLine, 'This line talks about Quantum.');
	assert.ok(orphanParsed.replacementLine.includes('[[HubNote]]'));

	const voiceRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{ role: 'system', content: 'Output template: Meeting / Lecture Notes.' },
				{ role: 'user', content: '<transcript>test</transcript>' },
			],
		}),
	});
	const voiceJson = await voiceRes.json();
	assert.ok(voiceJson.choices[0].message.content.includes('## Meeting Minutes'));

	const voiceCustomRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{
					role: 'system',
					content: 'Output template: Custom Vault Markdown Template.\n--- USER TEMPLATE START ---\n## Custom Voice Summary\n{{summary}}\n--- USER TEMPLATE END ---',
				},
				{ role: 'user', content: '<transcript>test</transcript>' },
			],
		}),
	});
	const voiceCustomJson = await voiceCustomRes.json();
	assert.ok(voiceCustomJson.choices[0].message.content.includes('## Custom Voice Summary'));

	// 4-1. Vault Health: 중복 노트 AI 병합 및 주간 정원사 리포트 분기
	const mergeRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: 'You are merging the markdown BODY of two overlapping Obsidian notes into ONE clean canonical body.',
			}],
		}),
	});
	const mergeJson = await mergeRes.json();
	const mergeContent = mergeJson.choices[0].message.content;
	assert.ok(!mergeContent.startsWith('---'));
	assert.ok(mergeContent.includes('Merged E2E Canonical Note'));

	const gardenerRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: 'You are an Obsidian Vault Gardener assistant.\nGenerate a Weekly Vault Gardener Report.',
			}],
		}),
	});
	const gardenerJson = await gardenerRes.json();
	const gardenerContent = gardenerJson.choices[0].message.content;
	assert.ok(gardenerContent.includes('gardener-report'));
	assert.ok(gardenerContent.includes('Review stale E2E tasks'));

	// 5. mock-slow 클라이언트 abort 동작 확인
	const ac = new AbortController();
	const slowRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-slow',
			stream: true,
			messages: [{ role: 'user', content: 'Slow stream' }],
		}),
		signal: ac.signal,
	});
	assert.equal(slowRes.status, 200);
	const reader = slowRes.body.getReader();
	const firstChunk = await reader.read();
	assert.equal(firstChunk.done, false);
	ac.abort();
	await reader.cancel().catch(() => {});

	// 6. /v1/audio/transcriptions 멀티파트 업로드 검증
	const form = new FormData();
	form.append('model', 'whisper-1');
	form.append('response_format', 'verbose_json');
	form.append('prompt', 'LuminaCustomTerm');
	form.append('file', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' }), 'test_audio.wav');

	const sttRes = await fetch(`${mock.url}/audio/transcriptions`, {
		method: 'POST',
		body: form,
	});
	assert.equal(sttRes.status, 200);
	const sttJson = await sttRes.json();
	assert.ok(sttJson.text.includes('VoiceTargetLink'));
	assert.equal(sttJson.segments.length, 2);

	const sttLogs = mock.getSttRequests();
	assert.equal(sttLogs.length, 1);
	assert.equal(sttLogs[0].filename, 'test_audio.wav');
	assert.equal(sttLogs[0].prompt, 'LuminaCustomTerm');

	// 7. E2E 장기메모리 마커 기반 tool_calls (비스트리밍/스트리밍) 및 후속 tool 라운드
	const memoryTools = [
		{ type: 'function', function: { name: 'lumina_save_memory', parameters: { type: 'object' } } },
	];
	const tcJsonRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: memoryTools,
			messages: [{ role: 'user', content: 'E2E_MEMORY_SAVE_GLOBAL: Prefer Korean comments' }],
		}),
	});
	assert.equal(tcJsonRes.status, 200);
	const tcJson = await tcJsonRes.json();
	assert.equal(tcJson.choices[0].finish_reason, 'tool_calls');
	assert.equal(tcJson.choices[0].message.tool_calls[0].function.name, 'lumina_save_memory');
	assert.deepEqual(JSON.parse(tcJson.choices[0].message.tool_calls[0].function.arguments), {
		scope: 'global',
		content: 'Prefer Korean comments',
	});

	const tcSseRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: true,
			tools: memoryTools,
			messages: [{ role: 'user', content: 'E2E_MEMORY_SAVE_PROJECT: Novel hero is Seojin' }],
		}),
	});
	assert.equal(tcSseRes.status, 200);
	const tcSseText = await tcSseRes.text();
	assert.ok(tcSseText.includes('"lumina_save_memory"'));
	assert.ok(tcSseText.includes('"finish_reason":"tool_calls"'));

	const followUpRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: memoryTools,
			messages: [
				{ role: 'user', content: 'E2E_MEMORY_SAVE_GLOBAL: Prefer Korean comments' },
				{ role: 'tool', tool_call_id: 'call_1', content: '[Memory Saved: m1 (global)] Prefer Korean comments' },
			],
		}),
	});
	const followUpJson = await followUpRes.json();
	assert.ok(followUpJson.choices[0].message.content.includes('Tool completed: [Memory Saved: m1 (global)]'));

	// 8. E2E Agent Skills 2단계 마커 (lumina_load_skill -> lumina_read_skill_resource -> 최종 응답)
	const skillTools = [
		{ type: 'function', function: { name: 'lumina_load_skill', parameters: { type: 'object' } } },
		{ type: 'function', function: { name: 'lumina_read_skill_resource', parameters: { type: 'object' } } },
	];
	const skillRound1Res = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: skillTools,
			messages: [{ role: 'user', content: 'E2E_SKILL_AUTO_LOAD:e2e-alpha|RESOURCE:references/guide.md' }],
		}),
	});
	const skillRound1Json = await skillRound1Res.json();
	assert.equal(skillRound1Json.choices[0].finish_reason, 'tool_calls');
	assert.equal(skillRound1Json.choices[0].message.tool_calls[0].function.name, 'lumina_load_skill');
	assert.deepEqual(JSON.parse(skillRound1Json.choices[0].message.tool_calls[0].function.arguments), {
		name: 'e2e-alpha',
	});

	const skillRound2Res = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: skillTools,
			messages: [
				{ role: 'user', content: 'E2E_SKILL_AUTO_LOAD:e2e-alpha|RESOURCE:references/guide.md' },
				{ role: 'assistant', content: null, tool_calls: skillRound1Json.choices[0].message.tool_calls },
				{ role: 'tool', tool_call_id: skillRound1Json.choices[0].message.tool_calls[0].id, content: '[Skill Loaded: e2e-alpha]' },
			],
		}),
	});
	const skillRound2Json = await skillRound2Res.json();
	assert.equal(skillRound2Json.choices[0].finish_reason, 'tool_calls');
	assert.equal(skillRound2Json.choices[0].message.tool_calls[0].function.name, 'lumina_read_skill_resource');
	assert.deepEqual(JSON.parse(skillRound2Json.choices[0].message.tool_calls[0].function.arguments), {
		name: 'e2e-alpha',
		path: 'references/guide.md',
	});

	const skillRound3Res = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: skillTools,
			messages: [
				{ role: 'user', content: 'E2E_SKILL_AUTO_LOAD:e2e-alpha|RESOURCE:references/guide.md' },
				{ role: 'assistant', content: null, tool_calls: skillRound1Json.choices[0].message.tool_calls },
				{ role: 'tool', tool_call_id: skillRound1Json.choices[0].message.tool_calls[0].id, content: '[Skill Loaded: e2e-alpha]' },
				{ role: 'assistant', content: null, tool_calls: skillRound2Json.choices[0].message.tool_calls },
				{ role: 'tool', tool_call_id: skillRound2Json.choices[0].message.tool_calls[0].id, content: '[Skill Resource: e2e-alpha/references/guide.md]\nGuide content' },
			],
		}),
	});
	const skillRound3Json = await skillRound3Res.json();
	assert.equal(skillRound3Json.choices[0].finish_reason, 'stop');
	assert.ok(skillRound3Json.choices[0].message.content.includes('Tool completed: [Skill Resource: e2e-alpha/references/guide.md]'));

	// 9. 실제 titleGenerator.ts 프롬프트 매칭 검증
	const titleRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{
					role: 'system',
					content:
						"You are a title generator. Reply with ONLY the title in 3-5 words, in the same language as the user's message.",
				},
				{
					role: 'user',
					content: 'Summarize the following user message into a very short title in 3-5 words.\n\nUser message: "Compare models"',
				},
			],
		}),
	});
	assert.equal(titleRes.status, 200);
	const titleJson = await titleRes.json();
	assert.equal(titleJson.choices[0].message.content, 'E2E Comparison Title');

	// 10. setRateLimitOnce (HTTP 429 + Retry-After) 및 setMalformedJsonOnce 검증
	mock.setRateLimitOnce('mock-model-a');
	const rlRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'Rate limit test' }],
		}),
	});
	assert.equal(rlRes.status, 429);
	assert.equal(rlRes.headers.get('retry-after'), '1');
	const rlRetryRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'Rate limit test' }],
		}),
	});
	assert.equal(rlRetryRes.status, 200);

	mock.setMalformedJsonOnce('mock-model-a');
	const malRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'Malformed JSON test' }],
		}),
	});
	assert.equal(malRes.status, 200);
	const malJson = await malRes.json();
	assert.equal(malJson.choices[0].message.content, 'MALFORMED_NON_JSON_RESPONSE_FOR_E2E');
	const malNextRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'After malformed test' }],
		}),
	});
	const malNextJson = await malNextRes.json();
	assert.ok(malNextJson.choices[0].message.content.includes('[RESP:mock-model-a]'));

	// 11. setBatchDelayMs 지연 동작 및 원복 검증
	mock.setBatchDelayMs(60);
	const delayStart = Date.now();
	const delayRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'Delay test' }],
		}),
	});
	const elapsed = Date.now() - delayStart;
	mock.setBatchDelayMs(0);
	assert.equal(delayRes.status, 200);
	assert.ok(elapsed >= 50, `Expected >= 50ms delay, got ${elapsed}ms`);

	// 12. E2E_MEMORY_UPDATE_GLOBAL & E2E_MEMORY_DELETE_GLOBAL 마커 tool_calls 검증
	const memCrudTools = [
		{ type: 'function', function: { name: 'lumina_update_memory', parameters: { type: 'object' } } },
		{ type: 'function', function: { name: 'lumina_delete_memory', parameters: { type: 'object' } } },
	];
	const updRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: memCrudTools,
			messages: [{ role: 'user', content: 'E2E_MEMORY_UPDATE_GLOBAL: m1 | Updated fact' }],
		}),
	});
	const updJson = await updRes.json();
	assert.equal(updJson.choices[0].message.tool_calls[0].function.name, 'lumina_update_memory');
	assert.deepEqual(JSON.parse(updJson.choices[0].message.tool_calls[0].function.arguments), {
		scope: 'global',
		id: 'm1',
		content: 'Updated fact',
	});

	const delRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: memCrudTools,
			messages: [{ role: 'user', content: 'E2E_MEMORY_DELETE_GLOBAL: m1' }],
		}),
	});
	const delJson = await delRes.json();
	assert.equal(delJson.choices[0].message.tool_calls[0].function.name, 'lumina_delete_memory');
	assert.deepEqual(JSON.parse(delJson.choices[0].message.tool_calls[0].function.arguments), {
		scope: 'global',
		id: 'm1',
	});

	// 13. SearXNG 호환 GET /search (ok / error / forbidden) 및 E2E_WEB_SEARCH tool_call 검증
	const searchOkRes = await fetch(`${mock.baseUrl}/search?q=obsidian&format=json`);
	assert.equal(searchOkRes.status, 200);
	const searchOkJson = await searchOkRes.json();
	assert.equal(searchOkJson.results.length, 2);
	assert.ok(searchOkJson.results[0].title.includes('obsidian'));
	assert.equal(mock.getSearchRequests().length, 1);

	mock.setSearchMode('error');
	const searchErrRes = await fetch(`${mock.baseUrl}/search?q=fail&format=json`);
	assert.equal(searchErrRes.status, 500);

	mock.setSearchMode('forbidden');
	const searchForbidRes = await fetch(`${mock.baseUrl}/search?q=forbid&format=json`);
	assert.equal(searchForbidRes.status, 403);
	mock.setSearchMode('ok');

	const webSearchTcRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: [{ type: 'function', function: { name: 'lumina_web_search', parameters: { type: 'object' } } }],
			messages: [{ role: 'user', content: 'E2E_WEB_SEARCH:Obsidian Lumina' }],
		}),
	});
	const webSearchTcJson = await webSearchTcRes.json();
	assert.equal(webSearchTcJson.choices[0].message.tool_calls[0].function.name, 'lumina_web_search');
	assert.deepEqual(JSON.parse(webSearchTcJson.choices[0].message.tool_calls[0].function.arguments), {
		query: 'Obsidian Lumina',
		max_results: 3,
	});

	// 14. setDropMidStreamOnce TCP 중간 강제 절단 검증
	mock.setDropMidStreamOnce('mock-model-a');
	await assert.rejects(async () => {
		const dropRes = await fetch(`${mock.url}/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: 'mock-model-a',
				stream: true,
				messages: [{ role: 'user', content: 'Drop mid stream' }],
			}),
		});
		assert.equal(dropRes.status, 200);
		// 스트림 끝까지 소비 시 서버 소켓 파괴로 인해 오류 발생해야 함
		await dropRes.text();
	});

	// 15. 인라인 자동완성 프롬프트 결정론적 응답 검증
	const acRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{
					role: 'system',
					content: 'You are an inline autocomplete AI for a markdown editor. Continue directly from the cursor.',
				},
				{
					role: 'user',
					content: 'Context text:\nE2E_AUTOCOMPLETE_PREFIX',
				},
			],
		}),
	});
	const acJson = await acRes.json();
	assert.equal(acJson.choices[0].message.content, ' completed ghost sentence.');

	// 16. RAG <context> 내 이전 E2E 토큰이 있어도 실제 User Question 토큰을 우선 매칭
	const ragMaskedRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: '<context>\n[1] E2E_PROMPTBAR_REWRITE stale chunk\n</context>\n\nUser Question: E2E_ONLINE_RECOVERED',
			}],
		}),
	});
	const ragMaskedJson = await ragMaskedRes.json();
	assert.ok(ragMaskedJson.choices[0].message.content.includes('E2E_ONLINE_RECOVERED'));
	assert.ok(!ragMaskedJson.choices[0].message.content.includes('E2E_PROMPTBAR_REWRITE'));

	// 17. Source-to-Note 합성 / 재정리, ThinkBlock, MCP 루프 read_note tool_call 검증
	const capDefaultRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: '<untrusted_source id="1">Body</untrusted_source>',
			}],
		}),
	});
	const capDefaultJson = await capDefaultRes.json();
	assert.ok(capDefaultJson.choices[0].message.content.includes('# E2E Captured Note'));

	const capShortRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: '<untrusted_source id="1">Body</untrusted_source>\nMake the summary noticeably shorter.',
			}],
		}),
	});
	const capShortJson = await capShortRes.json();
	assert.ok(capShortJson.choices[0].message.content.includes('## Concise E2E Summary'));

	const capRefineRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{
				role: 'user',
				content: '<untrusted_source id="1">Body</untrusted_source>\nE2E_CAPTURE_REFINE_TAG',
			}],
		}),
	});
	const capRefineJson = await capRefineRes.json();
	assert.ok(capRefineJson.choices[0].message.content.includes('E2E_CAPTURE_REFINE_TAG'));

	const thinkRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'E2E_THINK_BLOCK test' }],
		}),
	});
	const thinkJson = await thinkRes.json();
	assert.ok(thinkJson.choices[0].message.content.includes('<think>E2E reasoning step 1 -> step 2</think>'));

	const mcpReadTcRes = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			tools: [{ type: 'function', function: { name: 'read_note', parameters: { type: 'object' } } }],
			messages: [{ role: 'user', content: 'Please check E2E_MCP_LOOP_READ:folder/target.md' }],
		}),
	});
	const mcpReadTcJson = await mcpReadTcRes.json();
	assert.equal(mcpReadTcJson.choices[0].message.tool_calls[0].function.name, 'read_note');
	assert.deepEqual(JSON.parse(mcpReadTcJson.choices[0].message.tool_calls[0].function.arguments), {
		path: 'folder/target.md',
	});
});

test('Mock OpenAI server handles Deep Research prompts and unique .local search mode', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(async () => {
		await mock.close();
	});

	// 1. research 검색 모드: 매 호출 고유 .local 도메인 2건 반환
	mock.setSearchMode('research');
	const sr1 = await fetch(`${mock.baseUrl}/search?q=alpha&format=json`).then((r) => r.json());
	const sr2 = await fetch(`${mock.baseUrl}/search?q=beta&format=json`).then((r) => r.json());
	assert.equal(sr1.results.length, 2);
	assert.equal(sr2.results.length, 2);
	assert.ok(sr1.results[0].url.includes('.local/'));
	assert.notEqual(new URL(sr1.results[0].url).hostname, new URL(sr2.results[0].url).hostname);

	// 2. Planner 분기 (custom 프로바이더처럼 response_format 미전송)
	const planJson = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{
					role: 'system',
					content: 'You are a careful research planner for a personal knowledge base (Obsidian vault) and web search assistant.\nDecompose the user topic into 3 to 5 distinct, non-overlapping sub-questions.',
				},
				{ role: 'user', content: 'Research topic: E2E_RESEARCH_PRO\nSearch scope: web' },
			],
		}),
	}).then((r) => r.json());
	const parsedPlan = JSON.parse(planJson.choices[0].message.content);
	assert.equal(parsedPlan.subQuestions.length, 5);

	// 3. Gap Analyzer 분기 (1차 followup 반환 → 2차 빈 배열 반환)
	const gap1 = JSON.parse((await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{ role: 'system', content: 'You are a strict research gap analyzer.' },
				{ role: 'user', content: 'Topic: E2E_RESEARCH_PRO\n\nSub-questions:\n- q2: Second\n\nCollected evidence:\n- [E1] Note' },
			],
		}),
	}).then((r) => r.json())).choices[0].message.content);
	assert.equal(gap1.followUpQueries.length, 1);
	assert.equal(gap1.followUpQueries[0].subQuestionId, 'q2');
	assert.ok(gap1.followUpQueries[0].webQuery.includes('E2E_GAP_FOLLOWUP'));

	const gap2 = JSON.parse((await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{ role: 'system', content: 'You are a strict research gap analyzer.' },
				{ role: 'user', content: 'Topic: E2E_RESEARCH_PRO\n\nSub-questions:\n- q2: Second\n\nCollected evidence:\n- [E1] E2E_GAP_FOLLOWUP' },
			],
		}),
	}).then((r) => r.json())).choices[0].message.content);
	assert.equal(gap2.followUpQueries.length, 0);

	// 4. Insights Extractor 분기
	const insight = JSON.parse((await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{ role: 'system', content: 'Identify genuine potential contradictions/conflicts between sources (never invent fake conflicts) and unanswered knowledge gaps.' },
				{
					role: 'user',
					content: '<untrusted_evidence id="E1" type="web" title="Alpha Study">A</untrusted_evidence>\n<untrusted_evidence id="E2" type="web" title="Beta Study">B</untrusted_evidence>',
				},
			],
		}),
	}).then((r) => r.json())).choices[0].message.content);
	assert.equal(insight.conflicts[0].sourceA, 'Alpha Study');
	assert.equal(insight.conflicts[0].sourceB, 'Beta Study');
	assert.ok(insight.knowledgeGaps.length >= 1);

	// 5. Map-Reduce 배치 요약 분기
	const mapOut = (await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{ role: 'system', content: 'Extract key facts, statistics, quotes, and disagreements relevant to the research topic.' },
				{ role: 'user', content: '<untrusted_evidence id="E1" type="web" title="A">x</untrusted_evidence>\n<untrusted_evidence id="E4" type="web" title="B">y</untrusted_evidence>' },
			],
		}),
	}).then((r) => r.json())).choices[0].message.content;
	assert.ok(mapOut.includes('[E1]') && mapOut.includes('[E4]'));

	// 6. Final Report Synthesizer 분기 (Custom + Timeline + [E999] 환각)
	const synthSse = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: true,
			messages: [
				{
					role: 'system',
					content: 'You are Lumina Deep Research, an expert evidence-grounded research writer.\nCustom template structure:\n## Custom\n## Evolution Over Time',
				},
				{
					role: 'user',
					content: 'Research topic: E2E_RESEARCH_PRO\n<untrusted_evidence id="E1" type="web" title="A">x</untrusted_evidence>\n<untrusted_evidence id="E2" type="web" title="B">y</untrusted_evidence>',
				},
			],
		}),
	}).then((r) => r.text());
	const synthText = parseSseContent(synthSse);
	assert.ok(synthText.includes('[E1]'));
	assert.ok(synthText.includes('[E2]'));
	assert.ok(synthText.includes('[E999]'));
	assert.ok(synthText.includes('## Custom E2E Section'));
	assert.ok(synthText.includes('## Evolution Over Time'));
});

test('Daily Note AI mock replies return deterministic markdown and memory candidate JSON', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(() => mock.close());

	const post = async (prompt) => {
		const res = await fetch(`${mock.url}/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: 'mock-model-a',
				stream: false,
				messages: [{ role: 'user', content: prompt }],
			}),
		});
		const data = await res.json();
		return data.choices[0].message.content;
	};

	const morning = await post('You are Lumina’s Morning Briefing assistant. Today is 2026-12-25.\n### [[2026-12-24]]\nbody');
	assert.ok(morning.includes('[[2026-12-24]]'));
	assert.ok(!morning.includes('[!tip]'));

	const evening = await post('You are Lumina’s Evening Wrap-up assistant. Today is 2026-12-25.\n### [[Spec]]\nbody');
	assert.ok(evening.includes('[[Spec]]'));
	assert.ok(!evening.includes('[!summary]'));

	const mapChunk = await post('Summarize these daily notes (2026-12-19 ~ 2026-12-25) into concise bullets.\nAllowed basenames: 2026-12-24, 2026-12-25.');
	assert.ok(mapChunk.includes('[[2026-12-24]]'));

	const rollup = await post('Create a structured periodic retrospective covering 2026-12-19 through 2026-12-25.\nexisting basenames: 2026-12-24, 2026-12-25.');
	assert.ok(rollup.includes('## Key Accomplishments'));
	assert.ok(rollup.includes('[[2026-12-24]]'));

	const memJson = await post('Extract up to 3 durable, recurring user goals, preferences, or long-term decisions from the periodic review below.\n## Review');
	const parsed = JSON.parse(memJson);
	assert.equal(parsed.candidates.length, 1);
	assert.equal(parsed.candidates[0].content, 'E2E durable daily planning habit');
});

test('resetInjections clears pending fault injections and search/batch modes', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(() => mock.close());

	mock.setFailOnce('mock-model-a', 503);
	mock.setRateLimitOnce('mock-model-b');
	mock.setMalformedJsonOnce('mock-model-c');
	mock.setDropMidStreamOnce('mock-model-d');
	mock.setBatchDelayMs(500);
	mock.setSearchMode('error', { delayMs: 50 });

	mock.resetInjections();

	const resA = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'E2E_RESET_CHECK' }],
		}),
	});
	assert.equal(resA.status, 200);
	const dataA = await resA.json();
	assert.ok(dataA.choices[0].message.content.includes('[RESP:mock-model-a]'));

	const resSearch = await fetch(`${mock.baseUrl}/search?q=test&format=json`);
	assert.equal(resSearch.status, 200);
	const searchJson = await resSearch.json();
	assert.ok(Array.isArray(searchJson.results) && searchJson.results.length >= 1);
	assert.ok(searchJson.results[0].title.includes('Mock Result'));
});

test('setRejectParamOnce returns HTTP 400 once when param present, then succeeds without it', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(() => mock.close());

	mock.setRejectParamOnce('mock-model-a', 'temperature');

	const res1 = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			temperature: 0.7,
			reasoning_effort: 'high',
			top_p: 0.9,
			messages: [{ role: 'user', content: 'E2E_PARAM_REJECT' }],
		}),
	});
	assert.equal(res1.status, 400);
	const errBody = await res1.json();
	assert.equal(errBody.error.param, 'temperature');
	assert.ok(errBody.error.message.includes("Unsupported parameter: 'temperature'"));

	const recorded = mock.getChatRequests();
	assert.equal(recorded[0].reasoning_effort, 'high');
	assert.equal(recorded[0].top_p, 0.9);

	const res2 = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'E2E_PARAM_REJECT' }],
		}),
	});
	assert.equal(res2.status, 200);
	const okBody = await res2.json();
	assert.ok(okBody.choices[0].message.content.includes('[RESP:mock-model-a]'));

	// resetInjections clears rejectParamOnce as well
	mock.setRejectParamOnce('mock-model-b', 'top_p');
	mock.resetInjections();
	const res3 = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-b',
			stream: false,
			top_p: 0.5,
			messages: [{ role: 'user', content: 'E2E_RESET_PARAM' }],
		}),
	});
	assert.equal(res3.status, 200);
});

test('E2E_TEXT_TOOL_READ returns lumina_tool_call on round 1 and summary on round 2', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(() => mock.close());

	const r1 = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'E2E_TEXT_TOOL_READ:notes/secret.md' }],
		}),
	}).then((r) => r.json());
	const r1Text = r1.choices[0].message.content;
	assert.ok(r1Text.includes('<lumina_tool_call>'));
	assert.ok(r1Text.includes('"name":"read_note"'));
	assert.ok(r1Text.includes('notes/secret.md'));

	const r2 = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [
				{ role: 'user', content: 'E2E_TEXT_TOOL_READ:notes/secret.md' },
				{ role: 'assistant', content: r1Text },
				{ role: 'user', content: 'Tool result: MCP_TEXT_LOOP_SENTINEL_99' },
			],
		}),
	}).then((r) => r.json());
	const r2Text = r2.choices[0].message.content;
	assert.ok(r2Text.includes('[RESP:mock-model-a] Text tool completed:'));
	assert.ok(r2Text.includes('MCP_TEXT_LOOP_SENTINEL_99'));
});

test('summarization mock reply returns deterministic E2E_COMPRESSED_SUMMARY', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(() => mock.close());

	const res = await fetch(`${mock.url}/chat/completions`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: 'mock-model-a',
			stream: false,
			messages: [{ role: 'user', content: 'Here is a chat history.\n[Additional Conversation]\nUser: hi' }],
		}),
	}).then((r) => r.json());
	assert.ok(res.choices[0].message.content.includes('E2E_COMPRESSED_SUMMARY:'));
});

test('mock server handles Anthropic, Google Gemini, Tavily, and Brave routes', async (t) => {
	const mock = await startMockOpenAiServer();
	t.after(() => mock.close());

	// Anthropic non-stream & stream
	const anthNonStream = await fetch(`${mock.baseUrl}/v1/messages`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'x-api-key': 'anth-key',
			'anthropic-version': '2023-06-01',
		},
		body: JSON.stringify({
			model: 'claude-sonnet-4-6',
			stream: false,
			messages: [{ role: 'user', content: 'ANTH_TEST' }],
		}),
	}).then((r) => r.json());
	assert.ok(anthNonStream.content[0].text.includes('Anthropic Mock Reply (claude-sonnet-4-6): ANTH_TEST'));

	const anthStreamText = await fetch(`${mock.baseUrl}/v1/messages`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'x-api-key': 'anth-key' },
		body: JSON.stringify({
			model: 'claude-sonnet-4-6',
			stream: true,
			messages: [{ role: 'user', content: 'ANTH_SSE' }],
		}),
	}).then((r) => r.text());
	assert.ok(anthStreamText.includes('event: message_start'));
	assert.ok(anthStreamText.includes('event: content_block_delta'));
	assert.ok(anthStreamText.includes('event: message_stop'));
	assert.equal(mock.getAnthropicRequests().length, 2);
	assert.equal(mock.getAnthropicRequests()[1].stream, true);
	assert.equal(mock.getAnthropicRequests()[1].hasApiKey, true);

	// Google Gemini non-stream & stream
	const gemNonStream = await fetch(`${mock.baseUrl}/v1beta/models/gemini-2.5-flash:generateContent`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'gem-key' },
		body: JSON.stringify({
			contents: [{ role: 'user', parts: [{ text: 'GEM_TEST' }] }],
		}),
	}).then((r) => r.json());
	assert.ok(gemNonStream.candidates[0].content.parts[0].text.includes('Gemini Mock Reply (gemini-2.5-flash): GEM_TEST'));

	const gemStreamJson = await fetch(`${mock.baseUrl}/v1beta/models/gemini-2.5-flash:streamGenerateContent`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'x-goog-api-key': 'gem-key' },
		body: JSON.stringify({
			contents: [{ role: 'user', parts: [{ text: 'GEM_STREAM' }] }],
		}),
	}).then((r) => r.json());
	assert.equal(Array.isArray(gemStreamJson), true);
	assert.equal(gemStreamJson.length, 2);
	const gemText = gemStreamJson.map((c) => c.candidates[0].content.parts[0].text).join('');
	assert.ok(gemText.includes('Gemini Mock Reply (gemini-2.5-flash): GEM_STREAM'));
	assert.equal(mock.getGoogleRequests().length, 2);
	assert.equal(mock.getGoogleRequests()[1].method, 'streamGenerateContent');
	assert.equal(mock.getGoogleRequests()[1].hasApiKey, true);

	// Tavily search
	const tavilyRes = await fetch(`${mock.baseUrl}/search`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tav-key' },
		body: JSON.stringify({ query: 'TavilyQuery', include_raw_content: true }),
	}).then((r) => r.json());
	assert.equal(tavilyRes.results[0].title, 'Tavily E2E Result: TavilyQuery');
	assert.ok(tavilyRes.results[0].raw_content.includes('TavilyQuery'));

	// Brave LLM Context search
	const braveRes = await fetch(`${mock.baseUrl}/res/v1/llm/context?q=BraveQuery`, {
		method: 'GET',
		headers: { 'X-Subscription-Token': 'brave-key' },
	}).then((r) => r.json());
	assert.equal(braveRes.grounding.generic[0].title, 'Brave E2E Result: BraveQuery');

	const sReqs = mock.getSearchRequests();
	assert.equal(sReqs.some((r) => r.provider === 'tavily' && r.hasAuthHeader && r.query === 'TavilyQuery'), true);
	assert.equal(sReqs.some((r) => r.provider === 'brave' && r.hasTokenHeader && r.query === 'BraveQuery'), true);

	// Error mode for Tavily/Brave
	mock.setSearchMode('error');
	const tErr = await fetch(`${mock.baseUrl}/search`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ query: 'Fail' }),
	});
	const bErr = await fetch(`${mock.baseUrl}/res/v1/llm/context?q=Fail`);
	assert.equal(tErr.status, 503);
	assert.equal(bErr.status, 503);

	mock.clearRequests();
	assert.equal(mock.getAnthropicRequests().length, 0);
	assert.equal(mock.getGoogleRequests().length, 0);
	assert.equal(mock.getSearchRequests().length, 0);
});
