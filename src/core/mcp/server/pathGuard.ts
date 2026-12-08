import type LuminaPlugin from '../../../main';
import { isExcluded, isIncluded, isSensitiveConfigPath } from '../../../shared/utils/exclusions';
import { normalizeHistoryRootPath } from '../../../shared/utils/historyPathUtils';
import { getActiveProject } from '../../store/projectStore';

/**
 * 경로 접근 제어 및 쓰기 잠금 관리.
 * luminaMcpServer.ts에서 분리된 책임입니다.
 */
export class PathGuard {
	private writeLocks = new Set<string>();

	/**
	 * RAG 제외/포함 설정을 기반으로 에이전트 접근이 허용된 경로인지 확인합니다.
	 * agentRespectRagExclusions이 false이면 모든 경로 허용.
	 */
	isAgentPathAllowed(filePath: string, plugin: LuminaPlugin): boolean {
		// 숨김 폴더/파일, configDir, 민감 설정 파일은 agentRespectRagExclusions 설정과 무관하게 항상 차단
		if (isSensitiveConfigPath(filePath, plugin.app?.vault?.configDir)) {
			return false;
		}
		const mcpSettings = plugin.settings.mcp;
		if (!mcpSettings.agentRespectRagExclusions) {
			return true;
		}
		const project = getActiveProject();
		if (!isIncluded(filePath, project.ragIncludedPaths)) {
			return false;
		}
		// 사용자 지정 채팅 히스토리 루트 경로도 기본 제외 경로와 동일하게 보호
		const historyRoot = normalizeHistoryRootPath(plugin.settings?.chat?.historyPath);
		const excludedPaths = project.ragExcludedPaths.includes(historyRoot)
			? project.ragExcludedPaths
			: [...project.ragExcludedPaths, historyRoot];
		if (isExcluded(filePath, excludedPaths)) {
			return false;
		}
		return true;
	}

	/**
	 * 파일 경로에 대한 쓰기 잠금을 획득하고 작업을 실행합니다.
	 * 동일 경로에 대한 동시 수정을 방지합니다.
	 */
	async lock<T>(path: string, fn: () => Promise<T>): Promise<T> {
		if (this.writeLocks.has(path)) {
			throw new Error(`File ${path} is currently being modified by another operation.`);
		}
		this.writeLocks.add(path);
		try {
			return await fn();
		} finally {
			this.writeLocks.delete(path);
		}
	}
}