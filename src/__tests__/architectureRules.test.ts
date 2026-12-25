import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

const SRC_ROOT = path.resolve(__dirname, '..');

/**
 * 기존 아키텍처상 허용된 core -> features 역방향 참조 목록 (신규 역방향 의존 추가 방지용 ratchet allowlist).
 * 리팩터링으로 기존 예외가 제거되더라도 테스트는 깨지지 않도록 신규 위반만 차단한다.
 */
const ALLOWED_CORE_TO_FEATURE_IMPORTS = new Set<string>([
	'core/commands/commandManager.ts -> features/backup/backupManager',
	'core/commands/commandManager.ts -> features/editor/promptBarExtension',
	'core/events/eventManager.ts -> features/backup/backupManager',
	'core/events/eventManager.ts -> features/editor/promptBarExtension',
	'core/mcp/server/handlers/ragHandlers.ts -> features/rag/search',
	'core/mcp/server/handlers/readHandlers.ts -> features/rag/parsers/DocumentParserRouter',
	'core/mcp/server/handlers/utils/writeHandlerUtils.ts -> features/backup/backupManager',
	'core/settings/tabs/MiscTab.ts -> features/rag/embeddingStore',
	'core/settings/tabs/MiscTab.ts -> features/rag/projectIndexCache',
	'core/settings/tabs/MiscTab.ts -> features/rag/ragInitializer',
	'core/settings/tabs/MiscTab.ts -> features/rag/storage',
	'core/settings/tabs/RagTab.ts -> features/projects/ui/ProjectSettingsModal',
	'core/settings/tabs/RagTab.ts -> features/rag/projectIndexCache',
	'core/settings/tabs/RagTab.ts -> features/rag/queryOptimizer',
	'core/settings/tabs/RagTab.ts -> features/rag/ragInitializer',
	'core/settings/tabs/capture/CaptureSettingsSection.ts -> features/capture/capturePreferences',
	'core/settings/tabs/capture/CaptureSettingsSection.ts -> features/capture/templates/captureTemplates',
	'core/settings/tabs/chat/ChatHistorySection.ts -> features/rag/projectIndexCache',
	'core/settings/tabs/connections/ProviderCard.ts -> features/rag/queryOptimizer',
	'core/settings/tabs/connections/RagEngineSection.ts -> features/rag/ragInitializer',
	'core/settings/tabs/connections/TaskModelSection.ts -> features/rag/queryOptimizer',
	'core/settings/tabs/daily/DailyNoteSettingsSection.ts -> features/daily/dailyPreferences',
	'core/settings/tabs/daily/DailyNoteSettingsSection.ts -> features/daily/dailyTemplates',
	'core/settings/tabs/research/ResearchSettingsSection.ts -> features/research/researchPreferences',
	'core/settings/tabs/research/ResearchSettingsSection.ts -> features/research/templates/researchTemplates',
	'core/settings/tabs/voice/VoiceSettingsSection.ts -> features/voice/voicePreferences',
]);

/**
 * 기존 아키텍처상 허용된 feature 간 cross-feature 참조 목록 (신규 크로스 피처 의존 추가 방지용 ratchet allowlist).
 */
const ALLOWED_CROSS_FEATURE_IMPORTS = new Set<string>([
	'features/chat/ui/Sidebar.svelte -> features/rag/ui/DiscoveryPanel.svelte',
	'features/chat/ui/composables/useProjectSwitch.ts -> features/rag/ragInitializer',
	'features/chat/utils/ChatAttachmentHandler.ts -> features/rag/parsers/DocumentParserRouter',
	'features/chat/utils/cliFileBackupHelper.ts -> features/backup/backupManager',
	'features/chat/utils/fileAttachmentUtils.ts -> features/rag/parsers/DocumentParserRouter',
	'features/chat/utils/mcpToolHelper.ts -> features/web-search/webSearchTool',
	'features/chat/utils/ragSearchHelper.ts -> features/rag/indexer',
	'features/chat/utils/ragSearchHelper.ts -> features/rag/queryOptimizer',
	'features/chat/utils/ragSearchHelper.ts -> features/rag/reranker',
	'features/chat/utils/ragSearchHelper.ts -> features/rag/search',
	'features/chat/utils/ragSearchHelper.ts -> features/rag/utils/searchUtils',
	'features/chat/utils/toolExecutor.ts -> features/web-search/webSearchTool',
	'features/chat/utils/webSearchToolHelper.ts -> features/web-search/webSearchTool',
	'features/editor/quickActionHandler.ts -> features/chat/chatController',
	'features/projects/ui/ProjectSettingsModal.ts -> features/rag/projectIndexCache',
	'features/projects/ui/ProjectSettingsModal.ts -> features/rag/ragInitializer',
	'features/research/engine/researchCollector.ts -> features/rag/indexer',
	'features/research/engine/researchCollector.ts -> features/rag/reranker',
	'features/research/engine/researchCollector.ts -> features/rag/search',
	'features/research/engine/researchCollector.ts -> features/web-search/webSearchService',
	'features/research/engine/researchPlanner.ts -> features/rag/indexer',
	'features/research/engine/researchPlanner.ts -> features/rag/search',
	'features/research/engine/researchStateMachine.ts -> features/rag/indexer',
	'features/research/engine/researchStateMachine.ts -> features/web-search/webSearchService',
]);

/** 지정 디렉토리 하위의 모든 파일 경로를 POSIX 슬래시 형태로 재귀 수집한다. */
function collectFiles(dir: string, out: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			collectFiles(fullPath, out);
		} else {
			out.push(fullPath);
		}
	}
	return out;
}

/** `src/` 기준 POSIX 상대 경로를 반환한다. */
function toSrcRelativePosix(absPath: string): string {
	return path.relative(SRC_ROOT, absPath).split(path.sep).join('/');
}

/** TypeScript 프리프로세서(스캐너)를 이용해 정적/동적 import 및 re-export 경로 문자열을 추출한다. */
function extractRelativeSpecifiers(absPath: string, content: string): string[] {
	let scriptCode = content;
	if (absPath.endsWith('.svelte')) {
		const scriptBlocks: string[] = [];
		const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
		let match: RegExpExecArray | null;
		while ((match = scriptRe.exec(content)) !== null) {
			scriptBlocks.push(match[1]);
		}
		scriptCode = scriptBlocks.join('\n');
	}

	const preProcessed = ts.preProcessFile(scriptCode, true, false);
	return preProcessed.importedFiles
		.map(file => file.fileName)
		.filter(spec => spec.startsWith('.'));
}

describe('아키텍처 및 네이밍 규칙 가드', () => {
	const allSrcFiles = collectFiles(SRC_ROOT);

	it('레이어 간 역방향 및 신규 크로스 피처 import가 없다', () => {
		const productionFiles = allSrcFiles.filter(absPath => {
			const rel = toSrcRelativePosix(absPath);
			if (rel === 'core/worker/workerCode.ts') return false;
			if (rel.startsWith('core/mocks/')) return false;
			if (rel.endsWith('.test.ts') || rel.endsWith('.spec.ts') || rel.includes('__tests__/')) return false;
			return rel.endsWith('.ts') || rel.endsWith('.svelte');
		});

		const sharedViolations: string[] = [];
		const newCoreToFeatureViolations: string[] = [];
		const newCrossFeatureViolations: string[] = [];

		for (const absPath of productionFiles) {
			const rel = toSrcRelativePosix(absPath);
			const parts = rel.split('/');
			const layer = parts[0];
			const feature = layer === 'features' ? parts[1] : null;
			const content = fs.readFileSync(absPath, 'utf8');
			const specifiers = extractRelativeSpecifiers(absPath, content);

			for (const spec of specifiers) {
				const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
				const targetParts = resolved.split('/');
				const targetLayer = targetParts[0];
				const targetFeature = targetLayer === 'features' ? targetParts[1] : null;
				const edge = `${rel} -> ${resolved}`;

				if (layer === 'shared' && (targetLayer === 'core' || targetLayer === 'features')) {
					sharedViolations.push(edge);
				} else if (layer === 'core' && targetLayer === 'features') {
					if (!ALLOWED_CORE_TO_FEATURE_IMPORTS.has(edge)) {
						newCoreToFeatureViolations.push(edge);
					}
				} else if (layer === 'features' && targetLayer === 'features' && feature && targetFeature && feature !== targetFeature) {
					if (!ALLOWED_CROSS_FEATURE_IMPORTS.has(edge)) {
						newCrossFeatureViolations.push(edge);
					}
				}
			}
		}

		expect(sharedViolations, 'shared 레이어에서 core/ 또는 features/ 참조 금지').toEqual([]);
		expect(newCoreToFeatureViolations, '허용 목록 외 신규 core -> features 참조 금지').toEqual([]);
		expect(newCrossFeatureViolations, '허용 목록 외 신규 cross-feature 참조 금지').toEqual([]);
	}, 20_000);

	it('모든 Svelte 컴포넌트 파일명은 PascalCase를 따른다', () => {
		const svelteFiles = allSrcFiles.filter(absPath => {
			const rel = toSrcRelativePosix(absPath);
			return rel.endsWith('.svelte') && !rel.startsWith('core/mocks/');
		});

		const nonPascalFiles = svelteFiles
			.filter(absPath => {
				const baseName = path.basename(absPath, '.svelte');
				return !/^[A-Z][A-Za-z0-9]*$/.test(baseName);
			})
			.map(toSrcRelativePosix);

		expect(nonPascalFiles, 'Svelte 파일명은 PascalCase여야 함').toEqual([]);
	});
});
