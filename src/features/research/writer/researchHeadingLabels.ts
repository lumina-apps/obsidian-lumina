/**
 * researchHeadingLabels.ts
 *
 * 딥리서치 보고서의 자동 생성 섹션(참고 자료, 볼트 노트, 웹 출처, 상충 가능성, 지식 빈틈)
 * 헤딩·콜아웃 라벨을 언어 설정(`responseLanguage` → 미지정/auto 시 UI 언어 `t()`)에 맞춰 반환합니다.
 */

import { t } from '../../../shared/locales/helpers';

/** 보고서 자동 생성 섹션 및 콜아웃 라벨 묶음 */
export interface ResearchNoteHeadingLabels {
	/** 참고 자료 H2 제목 (`## ...`) */
	references: string;
	/** 볼트 노트 H3 제목 (`### ...`) */
	vaultNotes: string;
	/** 웹 출처 H3 제목 (`### ...`) */
	webSources: string;
	/** 상충 가능성 콜아웃 제목 (`> [!warning] ...`) */
	potentialConflicts: string;
	/** 지식 빈틈 및 미검증 항목 콜아웃 제목 (`> [!info] ...`) */
	knowledgeGaps: string;
}

/** 11개 지원 언어별 보고서 헤딩 라벨 (`src/shared/locales/*.json`의 `deepResearch.preview.headings`와 동기화) */
export const RESEARCH_HEADING_LABELS_BY_LANG: Readonly<Record<string, ResearchNoteHeadingLabels>> = {
	en: {
		references: 'References',
		vaultNotes: 'Vault Notes',
		webSources: 'Web Sources',
		potentialConflicts: 'Potential Conflicts',
		knowledgeGaps: 'Knowledge Gaps & Unverified Items',
	},
	ko: {
		references: '참고 자료',
		vaultNotes: '볼트 노트',
		webSources: '웹 출처',
		potentialConflicts: '상충 가능성',
		knowledgeGaps: '지식 빈틈 및 미검증 항목',
	},
	ja: {
		references: '参考文献',
		vaultNotes: 'ボルトノート',
		webSources: 'Web ソース',
		potentialConflicts: '矛盾の可能性',
		knowledgeGaps: '知識のギャップと未検証項目',
	},
	zh: {
		references: '参考资料',
		vaultNotes: '知识库笔记',
		webSources: '网络来源',
		potentialConflicts: '潜在冲突',
		knowledgeGaps: '知识空白与未验证项',
	},
	'zh-tw': {
		references: '參考資料',
		vaultNotes: '知識庫筆記',
		webSources: '網路來源',
		potentialConflicts: '潛在衝突',
		knowledgeGaps: '知識空白與未驗證項目',
	},
	es: {
		references: 'Referencias',
		vaultNotes: 'Notas de la bóveda',
		webSources: 'Fuentes web',
		potentialConflicts: 'Posibles conflictos',
		knowledgeGaps: 'Vacíos de conocimiento y puntos sin verificar',
	},
	pt: {
		references: 'Referências',
		vaultNotes: 'Notas do cofre',
		webSources: 'Fontes web',
		potentialConflicts: 'Possíveis conflitos',
		knowledgeGaps: 'Lacunas de conhecimento e itens não verificados',
	},
	de: {
		references: 'Quellen',
		vaultNotes: 'Vault-Notizen',
		webSources: 'Webquellen',
		potentialConflicts: 'Mögliche Widersprüche',
		knowledgeGaps: 'Wissenslücken & ungeprüfte Punkte',
	},
	fr: {
		references: 'Références',
		vaultNotes: 'Notes du coffre',
		webSources: 'Sources web',
		potentialConflicts: 'Conflits potentiels',
		knowledgeGaps: 'Lacunes et éléments non vérifiés',
	},
	ru: {
		references: 'Источники',
		vaultNotes: 'Заметки хранилища',
		webSources: 'Веб-источники',
		potentialConflicts: 'Возможные противоречия',
		knowledgeGaps: 'Пробелы в знаниях и неподтверждённые пункты',
	},
	it: {
		references: 'Riferimenti',
		vaultNotes: 'Note del vault',
		webSources: 'Fonti web',
		potentialConflicts: 'Potenziali conflitti',
		knowledgeGaps: 'Lacune informative ed elementi non verificati',
	},
};

const FRONTMATTER_BLOCK_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

const REFERENCE_HEADING_ALIASES: readonly string[] = [
	...new Set([
		...Object.values(RESEARCH_HEADING_LABELS_BY_LANG).map((l) => l.references),
		'Bibliography',
		'Sources',
		'참고자료',
		'참고 문헌',
		'참고문헌',
		'출처',
	]),
];

function escapeRegExp(raw: string): string {
	return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EXISTING_REFERENCES_HEADING_RE = new RegExp(
	`^#{2,3}\\s+(?:${REFERENCE_HEADING_ALIASES.map(escapeRegExp).join('|')})\\s*#*$`,
	'im',
);

const LEGACY_H2_REFERENCES_RE = new RegExp(
	`^##\\s+(?:${Object.values(RESEARCH_HEADING_LABELS_BY_LANG)
		.map((l) => escapeRegExp(l.references))
		.join('|')})\\s*$`,
	'gm',
);

/**
 * 언어 설정(`responseLanguage`)에 맞는 보고서 헤딩·콜아웃 라벨을 반환합니다.
 * 값이 비어 있거나 `'auto'`이면 현재 앱 UI 언어(`t()`)로 폴백합니다.
 */
export function resolveResearchHeadingLabels(
	responseLanguage?: string,
): ResearchNoteHeadingLabels {
	const normalized = responseLanguage?.trim().toLowerCase() ?? '';
	if (normalized && normalized !== 'auto') {
		const matched = RESEARCH_HEADING_LABELS_BY_LANG[normalized];
		if (matched) return matched;
	}

	return {
		references: t('deepResearch.preview.headings.references'),
		vaultNotes: t('deepResearch.preview.headings.vaultNotes'),
		webSources: t('deepResearch.preview.headings.webSources'),
		potentialConflicts: t('deepResearch.preview.headings.potentialConflicts'),
		knowledgeGaps: t('deepResearch.preview.headings.knowledgeGaps'),
	};
}

/**
 * 마크다운 본문(선행 YAML 프론트매터 제외)에 참고 자료/출처 계열 H2/H3 헤딩이 이미 있는지 검사합니다.
 */
export function hasExistingReferencesHeading(markdown: string): boolean {
	const bodyOnly = markdown.replace(FRONTMATTER_BLOCK_RE, '');
	return EXISTING_REFERENCES_HEADING_RE.test(bodyOnly);
}

/**
 * `referencesMarkdown` 필드가 없는 레거시 세션 마크다운에서 마지막 참고 자료 H2 섹션을 추출합니다.
 */
export function extractLegacyReferencesMarkdown(fullMarkdown: string): string {
	let lastIndex = -1;
	LEGACY_H2_REFERENCES_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LEGACY_H2_REFERENCES_RE.exec(fullMarkdown)) !== null) {
		lastIndex = match.index;
	}
	return lastIndex >= 0 ? fullMarkdown.slice(lastIndex).trim() : '';
}
