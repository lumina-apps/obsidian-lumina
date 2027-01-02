/**
 * 개별 파일 읽기 + 전처리 + 청킹 + 해시 비교를 담당합니다.
 */

import { App, TFile } from 'obsidian';
import type { ParentChunk, ChildChunk, ParseBinaryFn, MarkdownFilterOptions, DocumentMetadata } from '../../shared/types/rag.types';
import { hashString } from '../../shared/utils/hash';
import { isLuminaHistoryContent } from '../../shared/utils/historyPathUtils';
import { preprocessMarkdown } from '../../shared/utils/markdownPreprocessor';
import { BINARY_EXTENSIONS, DocumentParserRouter } from './parsers/DocumentParserRouter';
import { chunkDocument } from './chunker';

/** Obsidian metadataCache에서 청킹 보강용 경량 메타데이터를 추출합니다. */
function collectMetadataFromCache(app: App, file: TFile): DocumentMetadata | undefined {
	const cache = app.metadataCache?.getFileCache?.(file);
	if (!cache) return undefined;

	const fm = cache.frontmatter;
	const rawTitle = typeof fm?.title === 'string' ? fm.title.trim() : undefined;
	const tagSet = new Set<string>();

	if (fm?.tags !== undefined && fm.tags !== null) {
		const fmTags = Array.isArray(fm.tags)
			? fm.tags
			: typeof fm.tags === 'string'
				? fm.tags.split(',')
				: [fm.tags];
		for (const item of fmTags) {
			if (item === null || item === undefined) continue;
			if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') continue;
			const clean = String(item).replace(/^#+/, '').trim();
			if (clean) tagSet.add(clean);
		}
	}
	if (Array.isArray(cache.tags)) {
		for (const t of cache.tags) {
			const clean = typeof t?.tag === 'string' ? t.tag.replace(/^#+/, '').trim() : '';
			if (clean) tagSet.add(clean);
		}
	}

	const aliasSet = new Set<string>();
	if (fm?.aliases !== undefined && fm.aliases !== null) {
		const fmAliases = Array.isArray(fm.aliases) ? fm.aliases : [fm.aliases];
		for (const item of fmAliases) {
			if (item === null || item === undefined) continue;
			if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') continue;
			const clean = String(item).trim();
			if (clean) aliasSet.add(clean);
		}
	}

	if (!rawTitle && tagSet.size === 0 && aliasSet.size === 0) return undefined;

	return {
		...(rawTitle ? { title: rawTitle } : {}),
		...(tagSet.size > 0 ? { tags: Array.from(tagSet).slice(0, 8) } : {}),
		...(aliasSet.size > 0 ? { aliases: Array.from(aliasSet).slice(0, 5) } : {}),
	};
}

export interface ReadAndPrepareResult {
	parentChunks: ParentChunk[];
	childChunks: ChildChunk[];
	contentHash: number;
	/** 본문 해시 동일 시 mtime만 갱신 */
	skip: boolean;
}

/**
 * 파일 1개를 읽고 청킹까지 준비합니다.
 * @param file 대상 파일
 * @param app Obsidian App 인스턴스
 * @param parseBinaryFn 바이너리 파일 파싱 함수
 * @param parentChunkSize 상위 청크 크기 (문자 수)
 * @param parentChunkOverlap 상위 청크 겹침 크기 (문자 수)
 * @param childChunkSize 하위 청크 크기 (문자 수)
 * @param childChunkOverlap 하위 청크 겹침 크기 (문자 수)
 * @param fileHashes 기존 파일별 본문 해시 맵
 * @param indexedPaths 기존 인덱싱된 경로 Set
 * @param filterOptions 마크다운 콘텐츠 필터 옵션
 * @returns skip=true: 해시 동일, skip=false chunks=[]: 빈 파일, chunks≠[]: 임베딩 필요
 */
export async function readAndPrepareFile(
	file: TFile,
	app: App,
	parseBinaryFn: ParseBinaryFn,
	parentChunkSize: number,
	parentChunkOverlap: number,
	childChunkSize: number,
	childChunkOverlap: number,
	fileHashes: Record<string, number>,
	indexedPaths: Set<string>,
	filterOptions?: MarkdownFilterOptions,
): Promise<ReadAndPrepareResult> {
	const ext = file.extension?.toLowerCase() ?? '';
	let content: string;

	if (BINARY_EXTENSIONS.has(ext)) {
		const buffer = await app.vault.readBinary(file);
		content = await parseBinaryFn(buffer, ext);
	} else {
		const textContent = await app.vault.read(file);
		if (isLuminaHistoryContent(textContent)) {
			return { parentChunks: [], childChunks: [], contentHash: 0, skip: false };
		}
		content = await DocumentParserRouter.parseText(textContent, ext);
	}

	if (!content || !content.trim()) {
		return { parentChunks: [], childChunks: [], contentHash: 0, skip: false };
	}

	const preprocessedText = preprocessMarkdown(content, filterOptions);
	const fileMetadata = collectMetadataFromCache(app, file);
	// frontmatter(title/tags/aliases) 변경 시에도 contextPrefix·임베딩이 갱신되도록 해시에 포함
	const hashInput = fileMetadata
		? `${preprocessedText}\0${JSON.stringify(fileMetadata)}`
		: preprocessedText;
	const contentHash = hashString(hashInput);

	// 해시 동일 + 기존 청크 존재 → 재임베딩 불필요
	if (fileHashes[file.path] === contentHash && indexedPaths.has(file.path)) {
		return { parentChunks: [], childChunks: [], contentHash, skip: true };
	}

	const { parentChunks, childChunks } = chunkDocument(
		{ path: file.path, content, mtime: file.stat.mtime },
		parentChunkSize,
		parentChunkOverlap,
		childChunkSize,
		childChunkOverlap,
		filterOptions,
		fileMetadata,
		preprocessedText,
	);

	return { parentChunks, childChunks, contentHash, skip: false };
}