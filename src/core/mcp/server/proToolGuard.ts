import { debugLogger } from '../../../shared/debugLogger';
import { t } from '../../../shared/locales/helpers';
import type { ProFeatureId } from '../../../shared/types/entitlement.types';
import { canUseProFeature } from '../../store/entitlementStore';
import type { ToolName, ToolResult } from './toolTypes';

/**
 * Pro 전용 MCP 툴과 대응하는 ProFeatureId 단일 진실 공급원(SSOT) 매핑.
 * 여기에 등록된 툴은 반드시 canUseProFeature()가 true일 때만 노출 및 실행됩니다.
 */
export const PRO_TOOL_FEATURE_MAP: Partial<Record<ToolName, ProFeatureId>> = {
	get_vault_health_summary: 'vault-health',
	query_vault_health_issues: 'vault-health',
	get_broken_link_candidates: 'vault-health',
	get_orphan_link_suggestions: 'vault-health',
	queue_batch_job: 'batch-studio',
	list_batch_history: 'batch-studio',
	rollback_batch_run: 'batch-studio',
	extract_source_content: 'source-capture',
	capture_sources_to_note: 'source-capture',
	transcribe_audio_to_note: 'voice-note',
	list_pending_voice_notes: 'voice-note',
	get_semantic_neighbors: 'vault-health',
	export_semantic_graph_canvas: 'vault-health',
	normalize_tag_group: 'vault-health',
	fix_broken_links: 'vault-health',
	merge_duplicate_notes: 'vault-health',
	collect_research_evidence: 'deep-research',
	finalize_research_report: 'deep-research',
	run_deep_research: 'deep-research',
	list_research_sessions: 'deep-research',
	get_research_session: 'deep-research',
	plan_deep_research: 'deep-research',
	run_daily_briefing: 'daily-note',
	run_periodic_rollup: 'daily-note',
};

/**
 * 툴 이름에 매핑된 필수 ProFeatureId를 반환합니다.
 * 무료 공용 툴이면 null을 반환합니다.
 */
export function getRequiredProFeature(toolName: string): ProFeatureId | null {
	const featureId = PRO_TOOL_FEATURE_MAP[toolName as ToolName];
	return featureId ?? null;
}

/**
 * 현재 런타임 권한 상태에서 해당 MCP 툴을 목록에 노출할 수 있는지 판별합니다.
 * 무료 체험(Freemium) 여부와 무관하게 실제 유료 Pro 활성 상태(`canUseProFeature`)만 허용합니다.
 */
export function isProToolAllowed(toolName: string): boolean {
	const featureId = getRequiredProFeature(toolName);
	if (!featureId) return true;
	return canUseProFeature(featureId);
}

/**
 * Pro 권한 미보유 또는 만료로 툴 실행을 차단할 때 반환할 표준 오류 응답을 생성합니다.
 */
export function createProToolBlockedResult(
	toolName: string,
	featureId: ProFeatureId,
): ToolResult {
	debugLogger.logMcp(
		'Pro Tool Blocked',
		`Pro 전용 MCP 툴 접근 차단됨: ${toolName} (feature=${featureId})`,
		{ toolName, featureId },
	);
	return {
		isError: true,
		content: [
			{
				type: 'text',
				text: t('mcpServerTools.common.proRequired', {
					tool: toolName,
					feature: featureId,
				}),
			},
		],
	};
}

/**
 * 디스패치 진입점(2차 방어선)에서 Pro 툴 접근 권한을 검증합니다.
 * 무료 툴이거나 Pro 권한이 활성이면 null, 차단 대상이면 오류 ToolResult를 반환합니다.
 */
export function checkProToolAccess(toolName: string): ToolResult | null {
	const featureId = getRequiredProFeature(toolName);
	if (!featureId) return null;
	if (!canUseProFeature(featureId)) {
		return createProToolBlockedResult(toolName, featureId);
	}
	return null;
}

/**
 * 핸들러 내부 진입부(3차 방어선)에서 지정한 Pro 기능의 유료 활성 여부를 검증합니다.
 * 디스패처를 우회한 직접 핸들러 호출까지 차단합니다.
 */
export function assertProToolAccess(
	featureId: ProFeatureId,
	toolName: string,
): ToolResult | null {
	if (!canUseProFeature(featureId)) {
		return createProToolBlockedResult(toolName, featureId);
	}
	return null;
}
