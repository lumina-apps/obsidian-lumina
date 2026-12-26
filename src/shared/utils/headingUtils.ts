/**
 * 마크다운 문서의 ATX 헤딩 섹션 탐색·경계 계산·편집 유틸리티.
 * metadataCache 지연과 무관하게 실제 최신 본문 라인을 직접 파싱합니다.
 */

export interface ParsedHeading {
	level: number;
	heading: string;
	lineIndex: number;
	pathParts: string[];
}

export interface HeadingSection {
	heading: string;
	level: number;
	startLineIndex: number;
	endLineIndex: number;
	pathParts: string[];
}

export type HeadingMatchResult =
	| {
			ok: true;
			section: HeadingSection;
			lines: string[];
			eol: '\n' | '\r\n';
	  }
	| {
			ok: false;
			reason: 'not_found' | 'ambiguous' | 'invalid';
			message: string;
			availableHeadings?: ParsedHeading[];
	  };

export type HeadingInsertPosition = 'end' | 'start' | 'replace';

export interface ApplyHeadingEditOptions {
	heading: string;
	insertContent: string;
	position: HeadingInsertPosition;
	occurrence?: number;
	createIfMissing?: boolean;
	headingLevel?: number;
	/** true이면 start/end 삽입 시 인접 비공백 줄 사이에 빈 줄 1줄을 보장합니다. */
	ensureBlockSeparation?: boolean;
}

export type ApplyHeadingEditResult =
	| {
			ok: true;
			proposedContent: string;
			createdHeading: boolean;
			matchedHeading: string;
			startLine: number;
	  }
	| {
			ok: false;
			message: string;
	  };

const ATX_HEADING_REGEX = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;
const CODE_FENCE_REGEX = /^[ \t]{0,3}(`{3,}|~{3,})/;

/**
 * 마크다운 줄 배열에서 YAML 프론트매터와 코드 펜스 내부를 제외하고 ATX 헤딩 목록을 추출합니다.
 */
export function parseMarkdownHeadings(lines: string[]): ParsedHeading[] {
	const headings: ParsedHeading[] = [];
	const stack: Array<{ level: number; heading: string }> = [];

	let startIdx = 0;
	// 선두 YAML 프론트매터 건너뛰기
	if (lines.length > 0 && /^---\s*$/.test(lines[0])) {
		for (let i = 1; i < lines.length; i++) {
			if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) {
				startIdx = i + 1;
				break;
			}
		}
	}

	let fenceChar: '`' | '~' | null = null;
	let fenceLength = 0;

	for (let i = startIdx; i < lines.length; i++) {
		const line = lines[i];
		const fenceMatch = CODE_FENCE_REGEX.exec(line);
		if (fenceMatch) {
			const seq = fenceMatch[1];
			const ch = seq[0] as '`' | '~';
			if (fenceChar === null) {
				fenceChar = ch;
				fenceLength = seq.length;
				continue;
			}
			// 닫는 펜스는 동일 문자이면서 여는 길이 이상이고 뒤따르는 인포 문자열이 없어야 함
			const rest = line.slice(fenceMatch[0].length);
			if (fenceChar === ch && seq.length >= fenceLength && /^\s*$/.test(rest)) {
				fenceChar = null;
				fenceLength = 0;
				continue;
			}
		}

		if (fenceChar !== null) {
			continue;
		}

		const headingMatch = ATX_HEADING_REGEX.exec(line);
		if (!headingMatch) continue;

		const level = headingMatch[1].length;
		const heading = headingMatch[2].trim();

		while (stack.length > 0 && stack[stack.length - 1].level >= level) {
			stack.pop();
		}
		stack.push({ level, heading });

		headings.push({
			level,
			heading,
			lineIndex: i,
			pathParts: stack.map((item) => item.heading),
		});
	}

	return headings;
}

/**
 * 입력된 헤딩 검색어를 단일 세그먼트 또는 "상위 > 하위" 경로 세그먼트로 정규화합니다.
 */
export function normalizeHeadingQuery(rawHeading: string): string[] {
	const trimmed = rawHeading.trim();
	if (!trimmed) return [];

	const rawParts = trimmed.includes('>') ? trimmed.split('>') : [trimmed];
	return rawParts
		.map((part) => part.trim().replace(/^#{1,6}[ \t]+/, '').trim())
		.filter((part) => part.length > 0);
}

/**
 * 단일 헤딩 또는 경로 질의와 매칭되는 헤딩 후보를 찾습니다 (대소문자 정확 일치 우선, 없으면 무시 일치).
 */
function matchHeadings(headings: ParsedHeading[], segments: string[]): ParsedHeading[] {
	if (segments.length === 0) return [];

	const matchesSuffix = (pathParts: string[], caseSensitive: boolean): boolean => {
		if (pathParts.length < segments.length) return false;
		const offset = pathParts.length - segments.length;
		for (let i = 0; i < segments.length; i++) {
			const a = pathParts[offset + i];
			const b = segments[i];
			if (caseSensitive ? a !== b : a.toLowerCase() !== b.toLowerCase()) {
				return false;
			}
		}
		return true;
	};

	const isPath = segments.length > 1;
	const exactMatches = headings.filter((h) =>
		isPath ? matchesSuffix(h.pathParts, true) : h.heading === segments[0],
	);
	if (exactMatches.length > 0) return exactMatches;

	return headings.filter((h) =>
		isPath ? matchesSuffix(h.pathParts, false) : h.heading.toLowerCase() === segments[0].toLowerCase(),
	);
}

/**
 * 본문에서 요청한 헤딩 섹션의 시작~종료 줄 범위를 찾습니다.
 * 종료 범위에는 같거나 상위 레벨 헤딩 직전까지의 모든 하위 헤딩이 포함됩니다.
 */
export function findHeadingSection(
	content: string,
	rawHeading: string,
	occurrence?: number,
): HeadingMatchResult {
	const segments = normalizeHeadingQuery(rawHeading);
	if (segments.length === 0) {
		return {
			ok: false,
			reason: 'invalid',
			message: 'heading parameter is required.',
		};
	}

	const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(/\r?\n/);
	const headings = parseMarkdownHeadings(lines);
	const matches = matchHeadings(headings, segments);

	if (matches.length === 0) {
		const previewLimit = 30;
		const previewList = headings
			.slice(0, previewLimit)
			.map((h) => `${'#'.repeat(h.level)} ${h.heading} (line ${h.lineIndex + 1})`)
			.join(', ');
		const availableMsg =
			headings.length === 0
				? 'No headings found in note.'
				: `Available headings: ${previewList}${headings.length > previewLimit ? ` ... (+${headings.length - previewLimit} more)` : ''}`;
		return {
			ok: false,
			reason: 'not_found',
			message: `Heading "${rawHeading}" not found. ${availableMsg}`,
			availableHeadings: headings,
		};
	}

	if (matches.length > 1 && occurrence === undefined) {
		const candidates = matches
			.map((m, idx) => `#${idx + 1}: "${m.pathParts.join(' > ')}" (line ${m.lineIndex + 1})`)
			.join('; ');
		return {
			ok: false,
			reason: 'ambiguous',
			message: `Heading "${rawHeading}" matched ${matches.length} sections (${candidates}). Specify a hierarchical path like "Parent > Child" or set 'occurrence' (1-${matches.length}).`,
			availableHeadings: matches,
		};
	}

	if (occurrence !== undefined) {
		if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > matches.length) {
			return {
				ok: false,
				reason: 'invalid',
				message: `Invalid occurrence ${occurrence} for heading "${rawHeading}" (expected 1-${matches.length}).`,
			};
		}
	}

	const target = matches[(occurrence ?? 1) - 1];
	const targetIdx = headings.indexOf(target);
	let endLineIndex = lines.length;
	for (let i = targetIdx + 1; i < headings.length; i++) {
		if (headings[i].level <= target.level) {
			endLineIndex = headings[i].lineIndex;
			break;
		}
	}

	return {
		ok: true,
		section: {
			heading: target.heading,
			level: target.level,
			startLineIndex: target.lineIndex,
			endLineIndex,
			pathParts: target.pathParts,
		},
		lines,
		eol,
	};
}

/**
 * 특정 헤딩 섹션 아래에 내용을 삽입(start/end)하거나 섹션 본문을 교체(replace)한 새 문서 내용을 생성합니다.
 * createIfMissing이 true이고 헤딩이 없으면 문서 끝에 새 헤딩 섹션을 추가합니다.
 */
export function applyHeadingEdit(
	content: string,
	opts: ApplyHeadingEditOptions,
): ApplyHeadingEditResult {
	const res = findHeadingSection(content, opts.heading, opts.occurrence);

	if (!res.ok) {
		if (res.reason === 'not_found' && opts.createIfMissing) {
			if (opts.heading.includes('>')) {
				return {
					ok: false,
					message: 'Cannot use createIfMissing with a hierarchical heading path containing ">".',
				};
			}
			const cleanHeading = opts.heading.trim().replace(/^#{1,6}[ \t]+/, '').trim();
			if (!cleanHeading) {
				return { ok: false, message: 'heading parameter is required.' };
			}
			const rawLevel = opts.headingLevel ?? 2;
			const level = Number.isFinite(rawLevel) ? Math.min(6, Math.max(1, Math.floor(rawLevel))) : 2;
			const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
			const normalizedInsert = opts.insertContent.replace(/\r?\n/g, eol);
			const headingLine = `${'#'.repeat(level)} ${cleanHeading}`;
			const newSection = normalizedInsert.length > 0 ? `${headingLine}${eol}${normalizedInsert}` : headingLine;

			if (content.trim().length === 0) {
				return {
					ok: true,
					proposedContent: newSection,
					createdHeading: true,
					matchedHeading: cleanHeading,
					startLine: 1,
				};
			}

			const trimmedEnd = content.replace(/(?:\r?\n)+$/, '');
			const proposedContent = `${trimmedEnd}${eol}${eol}${newSection}`;
			const startLine = trimmedEnd.split(/\r?\n/).length + 2;
			return {
				ok: true,
				proposedContent,
				createdHeading: true,
				matchedHeading: cleanHeading,
				startLine,
			};
		}
		return { ok: false, message: res.message };
	}

	const { section, lines, eol } = res;
	const insertLines = opts.insertContent.split(/\r?\n/);
	const nextLines = [...lines];
	const firstInsertLine = insertLines[0] ?? '';
	const lastInsertLine = insertLines[insertLines.length - 1] ?? '';
	const insertStartsWithQuote = /^>/.test(firstInsertLine);
	const insertEndsWithQuote = /^>/.test(lastInsertLine);

	if (opts.position === 'start') {
		const insertAt = section.startLineIndex + 1;
		const linesToInsert = [...insertLines];
		// 콜아웃/인용구 블록이 바로 아래 문단에 lazy continuation으로 삼켜지지 않도록 경계 빈 줄 보장
		if (
			(insertEndsWithQuote || opts.ensureBlockSeparation) &&
			insertAt < nextLines.length &&
			nextLines[insertAt].trim().length > 0
		) {
			linesToInsert.push('');
		}
		nextLines.splice(insertAt, 0, ...linesToInsert);
	} else if (opts.position === 'end') {
		// 다음 헤딩 직전의 후행 빈 줄을 유지한 채 본문의 마지막 비어 있지 않은 줄 뒤에 삽입
		let insertAt = section.startLineIndex + 1;
		for (let i = section.endLineIndex - 1; i > section.startLineIndex; i--) {
			if (nextLines[i].trim().length > 0) {
				insertAt = i + 1;
				break;
			}
		}
		const linesToInsert = [...insertLines];
		const prevLine = insertAt > section.startLineIndex + 1 ? nextLines[insertAt - 1] : '';
		const prevLineIsQuote = /^>/.test(prevLine);
		// 이전 인용구/콜아웃과 병합되거나 새 콜아웃이 직전 문단에 붙지 않도록 경계 빈 줄 보장
		if (
			(insertStartsWithQuote || prevLineIsQuote || opts.ensureBlockSeparation) &&
			insertAt > section.startLineIndex + 1 &&
			prevLine.trim().length > 0
		) {
			linesToInsert.unshift('');
		}
		nextLines.splice(insertAt, 0, ...linesToInsert);
	} else {
		// replace: 헤딩 줄 다음부터 다음 헤딩 직전까지 본문만 교체
		const bodyCount = Math.max(0, section.endLineIndex - (section.startLineIndex + 1));
		const hasNextHeading = section.endLineIndex < nextLines.length;
		const replacement = [...insertLines];
		if (hasNextHeading && (replacement.length === 0 || replacement[replacement.length - 1].trim() !== '')) {
			replacement.push('');
		}
		nextLines.splice(section.startLineIndex + 1, bodyCount, ...replacement);
	}

	return {
		ok: true,
		proposedContent: nextLines.join(eol),
		createdHeading: false,
		matchedHeading: section.heading,
		startLine: section.startLineIndex + 1,
	};
}
