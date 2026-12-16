/**
 * settingSearchUtils.ts — 설정 화면 영문/현재 언어 양방향 검색 유틸리티
 */

import { getCurrentLoadedLocale, getEnLocale, getLanguage } from '../../shared/locales/helpers';

/**
 * 언어 공통 기술 약어/동의어 목록 (모든 언어에 공통 적용, 양방향 확장).
 * 범용 단어('key', 'pro', 'temp', 'budget', 'uri', 'mic' 등)는 과매칭을 막기 위해
 * 양방향 그룹에서 제외하고 ONE_WAY_SYNONYMS로만 단방향 확장합니다.
 */
export const COMMON_SYNONYMS: string[][] = [
	['rag', 'embedding', 'vector'],
	['mcp', 'server'],
	['api key', 'apikey'],
	['rerank', 'reranker'],
	['cache', 'caching', 'prompt caching'],
	['reasoning', 'thinking'],
	['license', 'polar'],
	['voice', 'stt', 'whisper', 'audio', 'transcript'],
	['capture', 'bookmarklet'],
	['ribbon', 'sidebar'],
	['frontmatter', 'yaml', 'properties'],
	['workflow', 'workflows'],
	['web', 'searxng', 'tavily', 'brave', 'perplexity', 'exa', 'serper', 'serpapi'],
];

/**
 * 단방향 확장 사전 (키워드를 직접 입력했을 때만 대상 용어로 확장).
 * 예: "temp" -> "temperature"는 허용하지만, "temperature" -> "temp"는 확장하지 않아
 * "template" 설정이 오매칭되는 것을 방지합니다.
 */
export const ONE_WAY_SYNONYMS: Record<string, string[]> = {
	temp: ['temperature'],
	api: ['api key', 'apikey'],
	pro: ['license', 'polar'],
	upgrade: ['license', 'polar'],
	mic: ['voice', 'stt', 'whisper', 'audio'],
	clip: ['capture'],
	uri: ['capture'],
};

/**
 * 언어별 단방향 확장 사전.
 */
export const LOCALE_ONE_WAY_SYNONYMS: Record<string, Record<string, string[]>> = {
	ko: {
		api: ['api 키', 'api key', 'apikey'],
		pro: ['라이선스', '라이센스', 'license'],
		프로: ['pro', '라이선스', '라이센스', 'license'],
		temp: ['temperature', '온도'],
	},
	ja: {
		api: ['api キー', 'api key', 'apikey'],
		pro: ['ライセンス', 'license'],
		temp: ['temperature', '温度'],
	},
	zh: {
		api: ['api 密钥', 'api key', 'apikey'],
		pro: ['许可证', 'license'],
		temp: ['temperature', '温度'],
	},
	'zh-tw': {
		api: ['api 金鑰', 'api key', 'apikey'],
		pro: ['授權', 'license'],
		temp: ['temperature', '溫度'],
	},
};

/**
 * 언어별 주요 설정 키워드 동의어 그룹 목록.
 * 각 그룹 내의 모든 단어는 상호 동의어로 자동 확장됩니다.
 */
export const LOCALE_SYNONYMS: Record<string, string[][]> = {
	ko: [
		['model', '모델'],
		['chat', '채팅', '대화', 'conversation'],
		['provider', '제공자', '프로바이더'],
		['temperature', '온도', '창의성'],
		['token', '토큰'],
		['prompt', '프롬프트'],
		['search', '검색', '탐색'],
		['language', '언어'],
		['rag', 'embedding', '임베딩', '지식'],
		['chunk', '청크', '조각'],
		['similarity', '유사도'],
		['mcp', 'server', '서버'],
		['advanced', '고급'],
		['project', '프로젝트'],
		['api key', 'apikey', 'api 키'],
		['vault', '보관함', '볼트'],
		['note', '노트', '문서'],
		['canvas', '캔버스'],
		['graph', '그래프'],
		['rerank', 'reranker', '리랭커', '리랭크'],
		['debug', 'log', '디버그', '로그'],
		['sync', '동기화'],
		['history', '히스토리', '채팅 기록', '대화 기록', '이력'],
		['web', '웹', '인터넷'],
		['cache', 'caching', '캐시', '캐싱'],
		['reasoning', 'thinking', '추론', '사고'],
		['license', '라이선스', '라이센스'],
		['voice', 'stt', 'whisper', '음성', '녹음', '보이스', '마이크'],
		['capture', 'bookmarklet', '캡처', '소스 노트화', '북마클릿'],
		['ribbon', '리본'],
		['frontmatter', 'yaml', '프론트매터', '속성'],
		['workflow', 'workflows', '워크플로우'],
	],
	ja: [
		['model', 'モデル'],
		['chat', 'チャット', '対話', '会話', 'conversation'],
		['provider', 'プロバイダー', '提供者'],
		['temperature', '温度', '創造性'],
		['token', 'トークン'],
		['prompt', 'プロンプト'],
		['search', '検索', 'サーチ'],
		['language', '言語'],
		['rag', 'embedding', '埋め込み', 'ベクター', '知識'],
		['chunk', 'チャンク', '断片'],
		['similarity', '類似度'],
		['mcp', 'server', 'サーバー'],
		['advanced', '高度', '詳細'],
		['project', 'プロジェクト'],
		['api key', 'apikey', 'api キー'],
		['vault', '保管庫', 'ボルト'],
		['note', 'ノート', '文書'],
		['canvas', 'キャンバス'],
		['graph', 'グラフ'],
		['rerank', 'reranker', 'リランカー', 'リランク'],
		['debug', 'log', 'デバッグ', 'ログ'],
		['sync', '同期'],
		['history', '履歴', 'ヒストリー'],
		['web', 'ウェブ', 'インターネット'],
		['cache', 'caching', 'キャッシュ', 'キャッシング'],
		['reasoning', 'thinking', '推論', '思考'],
		['voice', 'stt', 'whisper', '音声', '録音', 'マイク'],
		['capture', 'bookmarklet', 'キャプチャ', 'ブックマークレット'],
		['ribbon', 'リボン'],
		['frontmatter', 'yaml', 'フロントマター', 'プロパティ'],
		['workflow', 'workflows', 'ワークフロー'],
	],
	zh: [
		['model', '模型'],
		['chat', '聊天', '对话', 'conversation'],
		['provider', '提供商', '提供者'],
		['temperature', '温度', '创造力'],
		['token', '令牌'],
		['prompt', '提示词', '提示'],
		['search', '搜索', '查找'],
		['language', '语言'],
		['rag', 'embedding', '嵌入', '向量', '知识库', '知识'],
		['chunk', '分块', '切片'],
		['similarity', '相似度'],
		['mcp', 'server', '服务器'],
		['advanced', '高级'],
		['project', '项目'],
		['api key', 'apikey', 'api 密钥'],
		['vault', '仓库', '保险库'],
		['note', '笔记', '文档'],
		['canvas', '白板', '画布'],
		['graph', '图谱', '关系图'],
		['rerank', 'reranker', '重排', '重排序'],
		['debug', 'log', '调试', '日志'],
		['sync', '同步'],
		['history', '历史', '聊天记录', '对话记录'],
		['web', '网络', '网页'],
		['cache', 'caching', '缓存'],
		['reasoning', 'thinking', '推理', '思考'],
		['voice', 'stt', 'whisper', '语音', '录音', '麦克风'],
		['capture', 'bookmarklet', '采集', '书签'],
		['ribbon', '功能区'],
		['frontmatter', 'yaml', '属性', '前置元数据'],
		['workflow', 'workflows', '工作流'],
	],
	'zh-tw': [
		['model', '模型'],
		['chat', '聊天', '對話', 'conversation'],
		['provider', '提供商', '提供者'],
		['temperature', '溫度', '創造力'],
		['token', '權杖'],
		['prompt', '提示詞', '提示'],
		['search', '搜尋', '查找'],
		['language', '語言'],
		['rag', 'embedding', '嵌入', '向量', '知識庫', '知識'],
		['chunk', '分塊', '切片'],
		['similarity', '相似度'],
		['mcp', 'server', '伺服器'],
		['advanced', '進階', '高級'],
		['project', '專案', '項目'],
		['api key', 'apikey', 'api 金鑰'],
		['vault', '儲存庫', '保險庫'],
		['note', '筆記', '文件'],
		['canvas', '白板', '畫布'],
		['graph', '圖譜', '關聯圖'],
		['rerank', 'reranker', '重排', '重排序'],
		['debug', 'log', '除錯', '記錄檔', '日誌'],
		['sync', '同步'],
		['history', '歷史', '紀錄'],
		['web', '網路', '網頁'],
		['cache', 'caching', '快取'],
		['reasoning', 'thinking', '推理', '思考'],
		['voice', 'stt', 'whisper', '語音', '錄音', '麥克風'],
		['capture', 'bookmarklet', '擷取', '書籤'],
		['ribbon', '功能區'],
		['frontmatter', 'yaml', '屬性', '前置中繼資料'],
		['workflow', 'workflows', '工作流程'],
	],
};

export interface QueryTerm {
	value: string;
	/** true면 동의어 사전에서 자동 확장된 용어(짧은 영문은 단어 경계 매칭 적용) */
	isSynonym: boolean;
}

/** 하나의 입력 토큰과 그 동의어 후보 목록 (그룹 내부는 OR, 그룹 간에는 AND) */
export type QueryTermGroup = QueryTerm[];

/**
 * 동의어 그룹 목록 및 단방향 확장 맵으로부터 단어별 동의어 맵을 생성합니다.
 */
export function buildSynonymMap(
	groups: string[][],
	oneWay?: Record<string, string[]>
): Map<string, string[]> {
	const map = new Map<string, Set<string>>();
	for (const group of groups) {
		const words = group.map(w => w.trim().toLowerCase()).filter(Boolean);
		for (const w of words) {
			let set = map.get(w);
			if (!set) {
				set = new Set<string>();
				map.set(w, set);
			}
			for (const other of words) {
				set.add(other);
			}
		}
	}
	if (oneWay) {
		for (const [rawKey, targets] of Object.entries(oneWay)) {
			const key = rawKey.trim().toLowerCase();
			if (!key) continue;
			let set = map.get(key);
			if (!set) {
				set = new Set<string>([key]);
				map.set(key, set);
			}
			for (const target of targets) {
				const t = target.trim().toLowerCase();
				if (t) set.add(t);
			}
		}
	}
	const result = new Map<string, string[]>();
	for (const [k, v] of map.entries()) {
		result.set(k, Array.from(v));
	}
	return result;
}

const synonymCache = new Map<string, Map<string, string[]>>();

/**
 * 특정 로케일(또는 언어 무관 공통/전체)에 해당하는 동의어 맵을 반환합니다.
 */
export function getSynonymMapForLocale(locale?: string): Map<string, string[]> {
	const lang = (locale || getLanguage() || 'all').toLowerCase().replace('_', '-');
	const baseLang = lang.split('-')[0];

	const cacheKey = LOCALE_SYNONYMS[lang]
		? lang
		: LOCALE_SYNONYMS[baseLang]
		? baseLang
		: (lang === 'en' || lang === 'system' || !locale)
		? 'all'
		: lang;

	const cached = synonymCache.get(cacheKey);
	if (cached) return cached;

	let groups: string[][] = [...COMMON_SYNONYMS];
	const mergedOneWay: Record<string, string[]> = {};
	const addOneWay = (src?: Record<string, string[]>) => {
		if (!src) return;
		for (const [k, vals] of Object.entries(src)) {
			mergedOneWay[k] = mergedOneWay[k] ? [...mergedOneWay[k], ...vals] : [...vals];
		}
	};
	addOneWay(ONE_WAY_SYNONYMS);

	if (cacheKey !== 'all') {
		const localeGroups = LOCALE_SYNONYMS[cacheKey];
		if (localeGroups) {
			groups = groups.concat(localeGroups);
		}
		addOneWay(LOCALE_ONE_WAY_SYNONYMS[cacheKey]);
	} else {
		for (const localeGroups of Object.values(LOCALE_SYNONYMS)) {
			groups = groups.concat(localeGroups);
		}
		for (const localeOneWay of Object.values(LOCALE_ONE_WAY_SYNONYMS)) {
			addOneWay(localeOneWay);
		}
	}

	const map = buildSynonymMap(groups, mergedOneWay);
	synonymCache.set(cacheKey, map);
	return map;
}

function buildGroupForToken(token: string, synonymMap: Map<string, string[]>): QueryTermGroup {
	const group: QueryTermGroup = [{ value: token, isSynonym: false }];
	const seen = new Set<string>([token]);
	const synonyms = synonymMap.get(token);
	if (synonyms) {
		for (const syn of synonyms) {
			if (!seen.has(syn)) {
				seen.add(syn);
				group.push({ value: syn, isSynonym: true });
			}
		}
	}
	return group;
}

/**
 * 검색어를 AND 그룹 목록으로 확장합니다.
 * - 전체 구문이 동의어 사전에 등록된 경우(예: "api key", "prompt caching") 단일 그룹으로 처리합니다.
 * - 그 외 다중 단어 검색(예: "채팅 모델")은 각 단어를 별도 그룹으로 분리해 AND 조건으로 매칭합니다.
 */
export function expandQueryGroups(rawQuery: string, locale?: string): QueryTermGroup[] {
	const trimmed = rawQuery.replace(/\s+/g, ' ').trim().toLowerCase();
	if (!trimmed) return [];

	const synonymMap = getSynonymMapForLocale(locale);

	// 전체 구문이 등록된 복합 동의어(예: "api key", "채팅 기록")이면 단일 그룹으로 확장
	if (synonymMap.has(trimmed)) {
		return [buildGroupForToken(trimmed, synonymMap)];
	}

	const words = trimmed.split(' ').filter(Boolean);
	return words.map(word => buildGroupForToken(word, synonymMap));
}

/**
 * 검색어로부터 동의어/교차 언어 검색어 목록을 평탄화하여 추출합니다.
 * 예: "model" -> ["model", "모델"] (한국어 모드) 또는 ["model", "モデル"] (일본어 모드)
 *     "기본 모델" -> ["기본 모델", "기본", "model", "모델"]
 */
export function expandQueryTerms(rawQuery: string, locale?: string): string[] {
	const trimmed = rawQuery.replace(/\s+/g, ' ').trim().toLowerCase();
	if (!trimmed) return [];

	const terms = new Set<string>();
	terms.add(trimmed);

	for (const group of expandQueryGroups(trimmed, locale)) {
		for (const term of group) {
			terms.add(term.value);
		}
	}

	return Array.from(terms);
}

const SHORT_ASCII_WORD_RE = /^[a-z0-9]{1,4}$/;
const wordBoundaryRegexCache = new Map<string, RegExp>();

function getShortWordBoundaryRegex(term: string): RegExp {
	let re = wordBoundaryRegexCache.get(term);
	if (!re) {
		const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:s|es)?(?:$|[^a-z0-9])`);
		wordBoundaryRegexCache.set(term, re);
	}
	return re;
}

/**
 * 단일 텍스트가 검색 용어와 일치하는지 검사합니다.
 * 동의어로 자동 확장된 짧은 영문 토큰(4자 이하: log, web, pro, uri, mic 등)은
 * 다른 단어 중간에 끼어 오매칭되는 것(예: web->webgpu, pro->provider)을 막기 위해 단어 경계 매칭을 적용합니다.
 */
function matchesTerm(text: string, term: QueryTerm): boolean {
	if (!text) return false;
	if (term.isSynonym && SHORT_ASCII_WORD_RE.test(term.value)) {
		return getShortWordBoundaryRegex(term.value).test(text);
	}
	return text.includes(term.value);
}

/**
 * en.json과 현재 로드된 로케일 객체를 순회하여
 * 화면 텍스트 ↔ 영문 원본 텍스트 매핑 인덱스를 생성합니다.
 */
export function buildTranslationIndex(
	currentLocale: unknown,
	enLocale: unknown
): Map<string, string> {
	const map = new Map<string, string>();

	function walk(cur: unknown, en: unknown) {
		if (!cur || !en) return;
		if (typeof cur === 'string' && typeof en === 'string') {
			const c = cur.replace(/\s+/g, ' ').trim().toLowerCase();
			const e = en.replace(/\s+/g, ' ').trim().toLowerCase();
			if (c && e) {
				map.set(c, e);
				map.set(e, c);
			}
			return;
		}
		if (typeof cur === 'object' && typeof en === 'object') {
			for (const key of Object.keys(en)) {
				walk(
					(cur as Record<string, unknown>)[key],
					(en as Record<string, unknown>)[key]
				);
			}
		}
	}

	walk(currentLocale, enLocale);
	return map;
}

/**
 * 현재 활성화된 로케일과 en.json 간의 번역 인덱스를 반환합니다.
 */
export function getActiveTranslationIndex(): Map<string, string> {
	return buildTranslationIndex(getCurrentLoadedLocale(), getEnLocale());
}

function isQueryTermGroupList(
	input: string[] | QueryTermGroup[]
): input is QueryTermGroup[] {
	return input.length > 0 && Array.isArray(input[0]);
}

/**
 * 설정 항목(이름, 설명, 추가 텍스트)이 다국어 검색어와 일치하는지 검사합니다.
 * - `QueryTermGroup[]` 전달 시: 그룹 간 AND, 그룹 내 동의어 OR + 짧은 영문 동의어 단어 경계 매칭
 * - `string[]` 전달 시(하위 호환): 기존 OR 부분 일치
 */
export function isSettingItemMatchBilingual(
	name: string,
	desc: string,
	otherText: string,
	queryTermsOrGroups: string[] | QueryTermGroup[],
	translationMap: Map<string, string>
): boolean {
	if (queryTermsOrGroups.length === 0) return false;

	const n = name.replace(/\s+/g, ' ').trim().toLowerCase();
	const d = desc.replace(/\s+/g, ' ').trim().toLowerCase();
	const o = otherText.replace(/\s+/g, ' ').trim().toLowerCase();

	const enName = translationMap.get(n) ?? '';
	const enDesc = translationMap.get(d) ?? '';
	const fields = [n, d, o, enName, enDesc].filter(Boolean);

	if (isQueryTermGroupList(queryTermsOrGroups)) {
		return queryTermsOrGroups.every(group =>
			group.some(term => fields.some(field => matchesTerm(field, term)))
		);
	}

	for (const term of queryTermsOrGroups) {
		if (fields.some(field => field.includes(term))) {
			return true;
		}
	}

	return false;
}
