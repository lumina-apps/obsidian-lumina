import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
	ALL_PRO_FEATURES,
	PRODUCTION_RELEASED_FEATURES,
	canUseFeature,
	canUseProFeature,
	resetEntitlementState,
	setEntitlementState,
} from '../../store/entitlementStore';
import { getToolDefinitions } from './toolDefinitions';
import {
	dispatchToolHandler,
	registerProToolHandlers,
	resetRegisteredProToolHandlers,
} from './handlerRegistry';
import { PRO_TOOL_FEATURE_MAP, isProToolAllowed } from './proToolGuard';
import { LuminaMcpServer } from './luminaMcpServer';
import { PathGuard } from './pathGuard';
import type { ToolHandlerContext, ToolName } from './toolTypes';
import type { LuminaSettings } from '../../settings/settings.types';
import type { ProFeatureId } from '../../../shared/types/entitlement.types';

const ALL_PRO_MCP_TOOLS: ToolName[] = [
	'get_vault_health_summary',
	'query_vault_health_issues',
	'get_broken_link_candidates',
	'get_orphan_link_suggestions',
	'queue_batch_job',
	'list_batch_history',
	'rollback_batch_run',
	'extract_source_content',
	'capture_sources_to_note',
	'transcribe_audio_to_note',
	'list_pending_voice_notes',
	'get_semantic_neighbors',
	'export_semantic_graph_canvas',
	'normalize_tag_group',
	'fix_broken_links',
	'merge_duplicate_notes',
	'collect_research_evidence',
	'finalize_research_report',
	'run_deep_research',
	'list_research_sessions',
	'get_research_session',
	'plan_deep_research',
	'run_daily_briefing',
	'run_periodic_rollup',
];

function createMinimalSettings(): LuminaSettings {
	return {
		mcp: {
			serverEnableShellCommands: false,
		},
	} as unknown as LuminaSettings;
}

function createMinimalCtx(): ToolHandlerContext {
	return {
		plugin: {
			app: {
				vault: {
					configDir: '.obsidian',
				},
			},
			settings: createMinimalSettings(),
		} as unknown as ToolHandlerContext['plugin'],
		limitRead: 20000,
		limitAppend: 10000,
		snippetLen: 300,
		maxResults: 10,
	};
}

function setProState(
	features: readonly ProFeatureId[],
	status: 'active' | 'inactive' | 'expired' = 'active',
): void {
	setEntitlementState({
		tier: 'pro',
		status,
		enabledFeatures: new Set(features),
		releasedFeatures: new Set(PRODUCTION_RELEASED_FEATURES),
	});
}

describe('Pro MCP Tool Access Control & Guard', () => {
	let pathGuard: PathGuard;

	beforeEach(() => {
		resetEntitlementState();
		pathGuard = new PathGuard();
	});

	afterEach(() => {
		resetEntitlementState();
		resetRegisteredProToolHandlers();
		vi.restoreAllMocks();
	});

	it('maps all 24 Pro tools in PRO_TOOL_FEATURE_MAP', () => {
		for (const toolName of ALL_PRO_MCP_TOOLS) {
			expect(PRO_TOOL_FEATURE_MAP[toolName]).toBeDefined();
		}
	});

	it('hides all 24 Pro tools from Free users even when releasedFeatures includes Freemium access', () => {
		// Freemium 체험용 canUseFeature()는 true이지만 Pro MCP 툴은 반드시 차단되어야 함
		expect(canUseFeature('vault-health')).toBe(true);
		expect(canUseFeature('batch-studio')).toBe(true);
		expect(canUseFeature('source-capture')).toBe(true);
		expect(canUseFeature('voice-note')).toBe(true);
		expect(canUseProFeature('vault-health')).toBe(false);

		const defs = getToolDefinitions(createMinimalSettings());
		const names = new Set(defs.map((d) => d.name));

		for (const proTool of ALL_PRO_MCP_TOOLS) {
			expect(names.has(proTool)).toBe(false);
			expect(isProToolAllowed(proTool)).toBe(false);
		}
		// 기존 무료 툴(shell 제외 34개, read_daily_notes_range 포함)은 그대로 노출
		expect(defs.length).toBe(34);
		expect(names.has('read_note')).toBe(true);
		expect(names.has('read_daily_notes_range')).toBe(true);
	});

	it('blocks direct dispatchToolHandler calls to all 22 Pro tools when Free', async () => {
		const ctx = createMinimalCtx();

		for (const proTool of ALL_PRO_MCP_TOOLS) {
			const result = await dispatchToolHandler(proTool, {}, ctx, pathGuard);
			expect(result.isError).toBe(true);
			const text = result.content[0] && 'text' in result.content[0] ? result.content[0].text : '';
			expect(text).toContain('Lumina Pro');
			expect(text).toContain(proTool);
		}
	});

	it('blocks Pro tools when tier is pro but status is inactive or expired', async () => {
		const ctx = createMinimalCtx();

		for (const badStatus of ['inactive', 'expired'] as const) {
			setProState(ALL_PRO_FEATURES, badStatus);
			const defs = getToolDefinitions(createMinimalSettings());
			const names = new Set(defs.map((d) => d.name));

			for (const proTool of ALL_PRO_MCP_TOOLS) {
				expect(names.has(proTool)).toBe(false);
				const res = await dispatchToolHandler(proTool, {}, ctx, pathGuard);
				expect(res.isError).toBe(true);
			}
		}
	});

	it('exposes and allows only tools matching enabledFeatures when partial Pro is active', async () => {
		setProState(['vault-health'], 'active');
		const defs = getToolDefinitions(createMinimalSettings());
		const names = new Set(defs.map((d) => d.name));

		expect(names.has('get_vault_health_summary')).toBe(true);
		expect(names.has('query_vault_health_issues')).toBe(true);
		expect(names.has('get_broken_link_candidates')).toBe(true);
		expect(names.has('get_orphan_link_suggestions')).toBe(true);
		expect(names.has('get_semantic_neighbors')).toBe(true);
		expect(names.has('export_semantic_graph_canvas')).toBe(true);
		expect(names.has('normalize_tag_group')).toBe(true);
		expect(names.has('fix_broken_links')).toBe(true);
		expect(names.has('merge_duplicate_notes')).toBe(true);

		expect(names.has('queue_batch_job')).toBe(false);
		expect(names.has('list_batch_history')).toBe(false);
		expect(names.has('rollback_batch_run')).toBe(false);
		expect(names.has('extract_source_content')).toBe(false);
		expect(names.has('capture_sources_to_note')).toBe(false);
		expect(names.has('transcribe_audio_to_note')).toBe(false);
		expect(names.has('list_pending_voice_notes')).toBe(false);
		expect(names.has('collect_research_evidence')).toBe(false);
		expect(names.has('finalize_research_report')).toBe(false);
		expect(names.has('run_deep_research')).toBe(false);
		expect(names.has('list_research_sessions')).toBe(false);
		expect(names.has('get_research_session')).toBe(false);
		expect(names.has('plan_deep_research')).toBe(false);

		const ctx = createMinimalCtx();
		const blockedBatch = await dispatchToolHandler('queue_batch_job', {}, ctx, pathGuard);
		expect(blockedBatch.isError).toBe(true);
		const blockedCapture = await dispatchToolHandler('capture_sources_to_note', {}, ctx, pathGuard);
		expect(blockedCapture.isError).toBe(true);
		const blockedVoice = await dispatchToolHandler('transcribe_audio_to_note', {}, ctx, pathGuard);
		expect(blockedVoice.isError).toBe(true);
		const blockedResearch = await dispatchToolHandler('run_deep_research', {}, ctx, pathGuard);
		expect(blockedResearch.isError).toBe(true);

		setProState(['voice-note'], 'active');
		const voiceNames = new Set(getToolDefinitions(createMinimalSettings()).map((d) => d.name));
		expect(voiceNames.has('transcribe_audio_to_note')).toBe(true);
		expect(voiceNames.has('list_pending_voice_notes')).toBe(true);
		expect(voiceNames.has('capture_sources_to_note')).toBe(false);
		expect(voiceNames.has('collect_research_evidence')).toBe(false);

		setProState(['deep-research'], 'active');
		const researchNames = new Set(getToolDefinitions(createMinimalSettings()).map((d) => d.name));
		expect(researchNames.has('collect_research_evidence')).toBe(true);
		expect(researchNames.has('finalize_research_report')).toBe(true);
		expect(researchNames.has('run_deep_research')).toBe(true);
		expect(researchNames.has('list_research_sessions')).toBe(true);
		expect(researchNames.has('get_research_session')).toBe(true);
		expect(researchNames.has('plan_deep_research')).toBe(true);
		expect(researchNames.has('capture_sources_to_note')).toBe(false);
	});

	it('exposes all 24 Pro tools when full Pro entitlement is active', () => {
		setProState(ALL_PRO_FEATURES, 'active');
		const defs = getToolDefinitions(createMinimalSettings());
		const names = new Set(defs.map((d) => d.name));

		for (const proTool of ALL_PRO_MCP_TOOLS) {
			expect(names.has(proTool)).toBe(true);
			expect(isProToolAllowed(proTool)).toBe(true);
		}
		expect(defs.length).toBe(58);
	});

	it('broadcasts tools/list_changed to connected sessions when entitlement transitions and unsubscribes on stop', async () => {
		const ctx = createMinimalCtx();
		const mcpServer = new LuminaMcpServer(ctx.plugin, 0, 'test-token');

		const transportStub = (mcpServer as unknown as {
			httpTransport: { start: (f: () => Server) => Promise<void>; stop: () => Promise<void>; port: number };
		}).httpTransport;
		vi.spyOn(transportStub, 'start').mockResolvedValue(undefined);
		vi.spyOn(transportStub, 'stop').mockResolvedValue(undefined);

		await mcpServer.start();

		const sessionServer = mcpServer.createMcpServer();
		vi.spyOn(sessionServer, 'transport', 'get').mockReturnValue({} as NonNullable<Server['transport']>);
		const listChangedSpy = vi
			.spyOn(sessionServer, 'sendToolListChanged')
			.mockResolvedValue(undefined);

		// Free -> Pro 전환 시 알림 1회 발송
		setProState(ALL_PRO_FEATURES, 'active');
		expect(listChangedSpy).toHaveBeenCalledTimes(1);

		// 동일 상태로 재설정 시 중복 발송 안 함
		setProState(ALL_PRO_FEATURES, 'active');
		expect(listChangedSpy).toHaveBeenCalledTimes(1);

		// Pro -> Free 만료 전환 시 알림 추가 발송
		resetEntitlementState();
		expect(listChangedSpy).toHaveBeenCalledTimes(2);

		// stop() 이후에는 구독이 해제되어 더 이상 알림을 보내지 않음
		await mcpServer.stop();
		setProState(ALL_PRO_FEATURES, 'active');
		expect(listChangedSpy).toHaveBeenCalledTimes(2);
	});

	it('allows registered DI Pro handlers only when Pro is active and blocks before invocation when Free', async () => {
		const spyHandler = vi.fn().mockResolvedValue({
			content: [{ type: 'text', text: 'ok' }],
		});
		registerProToolHandlers({
			get_vault_health_summary: spyHandler,
		});

		const ctx = createMinimalCtx();

		// Free 상태에서는 등록된 핸들러가 호출조차 되지 않아야 함
		resetEntitlementState();
		const blockedRes = await dispatchToolHandler('get_vault_health_summary', {}, ctx, pathGuard);
		expect(blockedRes.isError).toBe(true);
		expect(spyHandler).not.toHaveBeenCalled();

		// Pro 활성 상태에서는 등록된 DI 핸들러가 정상 실행됨
		setProState(['vault-health'], 'active');
		const okRes = await dispatchToolHandler('get_vault_health_summary', {}, ctx, pathGuard);
		expect(okRes.isError).toBeUndefined();
		expect(spyHandler).toHaveBeenCalledTimes(1);
	});
});
