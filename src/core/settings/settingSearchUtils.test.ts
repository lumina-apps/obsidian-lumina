import { describe, it, expect } from 'vitest';
import {
	expandQueryGroups,
	buildTranslationIndex,
	isSettingItemMatchBilingual,
} from './settingSearchUtils';

/** 프로덕션 expandQueryGroups 결과를 평탄화해 동의어/교차언어 확장을 검증하는 테스트 헬퍼 */
function expandQueryTerms(rawQuery: string, locale?: string): string[] {
	const trimmed = rawQuery.replace(/\s+/g, ' ').trim().toLowerCase();
	if (!trimmed) return [];
	const terms = new Set<string>([trimmed]);
	for (const group of expandQueryGroups(trimmed, locale)) {
		for (const term of group) {
			terms.add(term.value);
		}
	}
	return Array.from(terms);
}

describe('settingSearchUtils', () => {
	describe('expandQueryTerms', () => {
		it('returns empty array for empty query', () => {
			expect(expandQueryTerms('')).toEqual([]);
			expect(expandQueryTerms('   ')).toEqual([]);
		});

		it('expands "model" to include "모델"', () => {
			const terms = expandQueryTerms('model');
			expect(terms).toContain('model');
			expect(terms).toContain('모델');
		});

		it('expands "모델" to include "model"', () => {
			const terms = expandQueryTerms('모델');
			expect(terms).toContain('모델');
			expect(terms).toContain('model');
		});

		it('expands "temperature" to include "온도" without expanding to "temp"', () => {
			const terms = expandQueryTerms('temperature', 'ko');
			expect(terms).toContain('temperature');
			expect(terms).toContain('온도');
			expect(terms).not.toContain('temp');
		});

		it('expands "chat" to include "채팅"', () => {
			const terms = expandQueryTerms('chat');
			expect(terms).toContain('chat');
			expect(terms).toContain('채팅');
		});

		it('expands multi-word query', () => {
			const terms = expandQueryTerms('chat model');
			expect(terms).toContain('chat model');
			expect(terms).toContain('chat');
			expect(terms).toContain('채팅');
			expect(terms).toContain('model');
			expect(terms).toContain('모델');
		});

		it('expands Japanese query when ja locale is specified', () => {
			const terms = expandQueryTerms('chat', 'ja');
			expect(terms).toContain('chat');
			expect(terms).toContain('チャット');
			expect(terms).not.toContain('채팅');
		});

		it('expands Simplified Chinese query when zh locale is specified', () => {
			const terms = expandQueryTerms('model', 'zh');
			expect(terms).toContain('model');
			expect(terms).toContain('模型');
			expect(terms).not.toContain('モデル');
		});

		it('expands Traditional Chinese query when zh-tw locale is specified', () => {
			const terms = expandQueryTerms('search', 'zh-tw');
			expect(terms).toContain('search');
			expect(terms).toContain('搜尋');
		});

		it('expands one-way abbreviations only from abbreviation to full term', () => {
			const tempTerms = expandQueryTerms('temp', 'ko');
			expect(tempTerms).toContain('temp');
			expect(tempTerms).toContain('temperature');
			expect(tempTerms).toContain('온도');

			const proTerms = expandQueryTerms('pro', 'ko');
			expect(proTerms).toContain('license');
			expect(proTerms).toContain('라이선스');

			const licenseTerms = expandQueryTerms('라이선스', 'ko');
			expect(licenseTerms).toContain('license');
			expect(licenseTerms).not.toContain('pro');
			expect(licenseTerms).not.toContain('프로');
			expect(licenseTerms).not.toContain('인증');
		});

		it('does not include overly broad synonyms like "기록" in debug or "키" in api', () => {
			const debugTerms = expandQueryTerms('디버그', 'ko');
			expect(debugTerms).toContain('debug');
			expect(debugTerms).toContain('log');
			expect(debugTerms).toContain('로그');
			expect(debugTerms).not.toContain('기록');

			const apiTerms = expandQueryTerms('api', 'ko');
			expect(apiTerms).toContain('api key');
			expect(apiTerms).toContain('api 키');
			expect(apiTerms).not.toContain('key');
			expect(apiTerms).not.toContain('키');
		});

		it('expands newly added workflow/voice/capture/ribbon synonyms', () => {
			const whisperTerms = expandQueryTerms('whisper');
			expect(whisperTerms).toContain('voice');
			expect(whisperTerms).toContain('stt');

			const bookmarkletTerms = expandQueryTerms('bookmarklet');
			expect(bookmarkletTerms).toContain('capture');

			const ribbonTerms = expandQueryTerms('ribbon', 'ko');
			expect(ribbonTerms).toContain('리본');
		});
	});

	describe('expandQueryGroups', () => {
		it('splits multi-word queries into separate AND groups', () => {
			const groups = expandQueryGroups('채팅 모델', 'ko');
			expect(groups).toHaveLength(2);
			expect(groups[0].map(t => t.value)).toContain('chat');
			expect(groups[1].map(t => t.value)).toContain('model');
		});

		it('keeps registered multi-word synonym phrases as a single group', () => {
			const groups = expandQueryGroups('api key', 'ko');
			expect(groups).toHaveLength(1);
			expect(groups[0].map(t => t.value)).toContain('api 키');
		});
	});

	describe('buildTranslationIndex', () => {
		it('builds bidirectional mapping between current and en locales', () => {
			const current = {
				settings: {
					connections: {
						defaultChatModel: {
							name: '기본 채팅 모델',
							desc: '대화에 사용할 모델',
						},
					},
				},
			};
			const en = {
				settings: {
					connections: {
						defaultChatModel: {
							name: 'Default Chat Model',
							desc: 'Model to use for conversations',
						},
					},
				},
			};

			const map = buildTranslationIndex(current, en);

			expect(map.get('기본 채팅 모델')).toBe('default chat model');
			expect(map.get('default chat model')).toBe('기본 채팅 모델');
			expect(map.get('대화에 사용할 모델')).toBe('model to use for conversations');
			expect(map.get('model to use for conversations')).toBe('대화에 사용할 모델');
		});
	});

	describe('isSettingItemMatchBilingual', () => {
		const translationMap = new Map<string, string>([
			['기본 채팅 모델', 'default chat model'],
			['default chat model', '기본 채팅 모델'],
			['리랭커 모델 (선택)', 'reranker model (optional)'],
			['reranker model (optional)', '리랭커 모델 (선택)'],
			['온도 (temperature)', 'temperature'],
			['temperature', '온도 (temperature)'],
			['대화에 기본으로 사용할 채팅 모델을 선택합니다.', 'select the default chat model for conversations.'],
			['로컬 임베딩 webgpu 가속', 'local embedding webgpu acceleration'],
			['디버그 모드', 'debug mode'],
			['llm 요청/응답 등 내부 동작 로그를 확인합니다.', 'view internal operation logs such as llm requests/responses.'],
		]);

		it('matches Korean setting name when searching with English "model"', () => {
			const queryTerms = expandQueryTerms('model');
			const matched = isSettingItemMatchBilingual(
				'기본 채팅 모델',
				'설정 설명입니다.',
				'',
				queryTerms,
				translationMap
			);
			expect(matched).toBe(true);
		});

		it('matches Korean setting name when searching with Korean "모델"', () => {
			const queryTerms = expandQueryTerms('모델');
			const matched = isSettingItemMatchBilingual(
				'기본 채팅 모델',
				'설정 설명입니다.',
				'',
				queryTerms,
				translationMap
			);
			expect(matched).toBe(true);
		});

		it('matches Korean setting name when searching with English "temperature"', () => {
			const queryTerms = expandQueryTerms('temperature');
			const matched = isSettingItemMatchBilingual(
				'온도 (Temperature)',
				'창의성 조절',
				'',
				queryTerms,
				translationMap
			);
			expect(matched).toBe(true);
		});

		it('matches Korean setting name when searching with Korean "온도"', () => {
			const queryTerms = expandQueryTerms('온도');
			const matched = isSettingItemMatchBilingual(
				'온도 (Temperature)',
				'창의성 조절',
				'',
				queryTerms,
				translationMap
			);
			expect(matched).toBe(true);
		});

		it('matches when query is in description in English', () => {
			const queryTerms = expandQueryTerms('conversations');
			const matched = isSettingItemMatchBilingual(
				'기본 설정',
				'대화에 기본으로 사용할 채팅 모델을 선택합니다.',
				'',
				queryTerms,
				translationMap
			);
			expect(matched).toBe(true);
		});

		it('matches Japanese setting with English search term', () => {
			const jaMap = new Map<string, string>([
				['デフォルトチャットモデル', 'default chat model'],
				['default chat model', 'デフォルトチャットモデル'],
			]);
			const queryTerms = expandQueryTerms('chat', 'ja');
			const matched = isSettingItemMatchBilingual(
				'デフォルトチャットモデル',
				'モデルの設定です。',
				'',
				queryTerms,
				jaMap
			);
			expect(matched).toBe(true);
		});

		it('does not match unrelated query', () => {
			const queryTerms = expandQueryTerms('xyzcompletelyunrelated');
			const matched = isSettingItemMatchBilingual(
				'기본 채팅 모델',
				'설정 설명입니다.',
				'',
				queryTerms,
				translationMap
			);
			expect(matched).toBe(false);
		});

		it('applies AND logic across multi-word queries with QueryTermGroup[]', () => {
			const groups = expandQueryGroups('채팅 모델', 'ko');
			expect(
				isSettingItemMatchBilingual('기본 채팅 모델', '설명', '', groups, translationMap)
			).toBe(true);
			expect(
				isSettingItemMatchBilingual('리랭커 모델 (선택)', 'RAG 검색 결과 재정렬', '', groups, translationMap)
			).toBe(false);
			expect(
				isSettingItemMatchBilingual('채팅 기록 자동 저장', '채팅 기록을 자동으로 저장합니다.', '', groups, translationMap)
			).toBe(false);
		});

		it('prevents false positives for "디버그" against chat history, memory, and MCP settings', () => {
			const groups = expandQueryGroups('디버그', 'ko');
			expect(
				isSettingItemMatchBilingual('디버그 모드', 'LLM 요청/응답 등 내부 동작 로그를 확인합니다.', '', groups, translationMap)
			).toBe(true);
			expect(
				isSettingItemMatchBilingual('채팅 기록 자동 저장', '채팅 기록을 자동으로 저장합니다.', '', groups, translationMap)
			).toBe(false);
			expect(
				isSettingItemMatchBilingual('기억 저장 방식', 'AI가 기억을 자동으로 기록할지 선택합니다.', '', groups, translationMap)
			).toBe(false);
			expect(
				isSettingItemMatchBilingual('외부 터미널 CLI용 MCP 설정 자동 생성', 'MCP 인증 토큰이 평문으로 기록되므로 주의하세요.', '', groups, translationMap)
			).toBe(false);
		});

		it('uses word-boundary matching for short ASCII synonyms so "웹" does not match WebGPU', () => {
			const webGroups = expandQueryGroups('웹', 'ko');
			expect(
				isSettingItemMatchBilingual('로컬 임베딩 WebGPU 가속', 'WebGPU 백엔드를 선택합니다.', '', webGroups, translationMap)
			).toBe(false);
			expect(
				isSettingItemMatchBilingual('Web Search', 'Allow web search tool', '', webGroups, translationMap)
			).toBe(true);

			// Short ASCII synonym "log" matches plural "logs" but not substring inside "dialog"
			const debugGroups = expandQueryGroups('디버그', 'ko');
			expect(
				isSettingItemMatchBilingual('Internal Diagnostics', 'View operation logs', '', debugGroups, translationMap)
			).toBe(true);
			expect(
				isSettingItemMatchBilingual('Confirm Dialog', 'Show confirmation dialog', '', debugGroups, translationMap)
			).toBe(false);
		});

		it('still allows prefix substring match for user-typed short queries', () => {
			const groups = expandQueryGroups('deb', 'ko');
			expect(
				isSettingItemMatchBilingual('디버그 모드', 'LLM 요청/응답 등 내부 동작 로그를 확인합니다.', '', groups, translationMap)
			).toBe(true);
		});
	});
});
