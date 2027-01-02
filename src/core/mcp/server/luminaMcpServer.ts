import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
	CallToolRequestSchema,
	GetPromptRequestSchema,
	ListPromptsRequestSchema,
	ListResourcesRequestSchema,
	ListResourceTemplatesRequestSchema,
	ListToolsRequestSchema,
	ReadResourceRequestSchema,
	type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import type LuminaPlugin from '../../../main';
import { debugLogger } from '../../../shared/debugLogger';
import { formatMcpError } from '../../../shared/utils/mcpUtils';
import { t } from '../../../shared/locales/helpers';
import { SafeJsonSchemaValidator } from '../safeValidator';
import { entitlementStore } from '../../store/entitlementStore';
import type { EntitlementState } from '../../../shared/types/entitlement.types';
import { getToolDefinitions } from './toolDefinitions';
import { dispatchToolHandler } from './handlerRegistry';
import { HttpTransport } from './httpTransport';
import { PathGuard } from './pathGuard';
import {
	handleListResources,
	handleListResourceTemplates,
	handleReadResource,
} from './resourceHandlers';
import { handleGetPrompt, handleListPrompts } from './promptHandlers';
import type { ToolArguments, ToolHandlerContext, McpLimits } from './toolTypes';

export class LuminaMcpServer {
	private httpTransport: HttpTransport;
	public readonly pathGuard: PathGuard;
	private plugin: LuminaPlugin;
	private activeServers = new Set<McpServer>();
	private unsubEntitlement: (() => void) | null = null;
	private unsubSkills: (() => void) | null = null;
	public port: number;
	public authToken: string;

	constructor(plugin: LuminaPlugin, port: number, authToken: string) {
		this.plugin = plugin;
		this.port = port;
		this.authToken = authToken;

		this.httpTransport = new HttpTransport(port, authToken);
		this.pathGuard = new PathGuard();
	}

	// ─── 설정에서 제한값 추출 ────────────────────────────────────────────────

	private getLimits(): McpLimits {
		const mcpSettings = this.plugin.settings.mcp;
		return {
			limitRead: mcpSettings.serverMaxReadChars || 20000,
			limitAppend: mcpSettings.serverMaxAppendChars || 10000,
			snippetLen: mcpSettings.serverSearchSnippetLength || 300,
			maxResults: mcpSettings.serverSearchMaxResults || 10,
		};
	}

	private buildContext(signal?: AbortSignal): ToolHandlerContext {
		const limits = this.getLimits();
		return {
			plugin: this.plugin,
			signal,
			origin: 'remote',
			...limits,
		};
	}

	private static buildEntitlementSignature(state: EntitlementState): string {
		const enabled = Array.from(state.enabledFeatures).sort().join(',');
		return `${state.tier}:${state.status}:${enabled}`;
	}

	// ─── MCP 인스턴스 생성 및 핸들러 등록 ─────────────────────────────────────

	public createMcpServer(): McpServer {
		const server = new McpServer(
			{
				name: 'Lumina-MCP-Server',
				version: '1.0.0',
			},
			{
				capabilities: {
					tools: {
						listChanged: true,
					},
					resources: {
						listChanged: true,
					},
					prompts: {
						listChanged: true,
					},
				},
				jsonSchemaValidator: new SafeJsonSchemaValidator(),
			},
		);

		this.activeServers.add(server);
		const prevOnClose = server.server.onclose;
		server.server.onclose = () => {
			this.activeServers.delete(server);
			prevOnClose?.();
		};

		// ListTools 핸들러
		server.server.setRequestHandler(ListToolsRequestSchema, async () => {
			return {
				tools: getToolDefinitions(this.plugin.settings),
			};
		});

		// CallTool 핸들러
		server.server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
			const { name, arguments: rawArgs } = request.params;
			const args: ToolArguments = (rawArgs as Record<string, unknown>) ?? {};
			const ctx = this.buildContext(extra?.signal);
			const callStart = Date.now();

			try {
				const result = await dispatchToolHandler(name, args, ctx, this.pathGuard);
				const durationMs = Date.now() - callStart;
				debugLogger.logMcp(
					'Server Tool Call',
					`MCP 서버 툴 처리: ${name} (${durationMs}ms${result.isError ? ', isError=true' : ''})`,
					{ name, durationMs, isError: Boolean(result.isError) },
				);
				return result;
			} catch (e) {
				const durationMs = Date.now() - callStart;
				const message = formatMcpError(e).message;
				debugLogger.logMcp(
					'Server Tool Error',
					`MCP 서버 툴 예외: ${name} (${durationMs}ms) - ${message}`,
					{ name, durationMs, error: message },
				);
				debugLogger.logError('mcp', formatMcpError(e));
				return {
					isError: true,
					content: [{ type: 'text' as const, text: t('mcpServerTools.common.executionError', { error: message }) }],
				};
			}
		});

		// Resources 핸들러 (읽기 전용 볼트/활성/데일리 노트 노출)
		server.server.setRequestHandler(ListResourcesRequestSchema, async () => {
			return handleListResources(this.buildContext(), this.pathGuard);
		});

		server.server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => {
			return handleListResourceTemplates();
		});

		server.server.setRequestHandler(ReadResourceRequestSchema, async (request, extra) => {
			const uri = request.params.uri;
			const result = await handleReadResource(uri, this.buildContext(extra?.signal), this.pathGuard);
			debugLogger.logMcp('Server Resource Read', `MCP 리소스 읽기: ${uri}`, { uri });
			return result;
		});

		// Prompts 핸들러 (사용자 Agent Skills 노출)
		server.server.setRequestHandler(ListPromptsRequestSchema, async () => {
			const result = await handleListPrompts(this.plugin);
			this.ensureSkillSubscription();
			return result;
		});

		server.server.setRequestHandler(GetPromptRequestSchema, async (request) => {
			const { name, arguments: promptArgs } = request.params;
			const result = await handleGetPrompt(name, promptArgs, this.plugin);
			this.ensureSkillSubscription();
			debugLogger.logMcp('Server Prompt Get', `MCP 프롬프트 조회: ${name}`, { name });
			return result;
		});

		return server;
	}

	// ─── 수명주기 ────────────────────────────────────────────────────────────

	/** 지연 초기화된 SkillManager 변경을 구독해 prompts/list_changed 알림을 브로드캐스트합니다. */
	private ensureSkillSubscription(): void {
		if (this.unsubSkills) return;
		const skillManager = this.plugin.skillManager;
		if (!skillManager) return;
		this.unsubSkills = skillManager.subscribe(() => {
			for (const server of this.activeServers) {
				if (server.isConnected()) {
					void server.server.sendPromptListChanged().catch(() => {
						// 연결 종료 레이스 시 발생하는 알림 전송 오류 무시
					});
				}
			}
		});
	}

	private ensureEntitlementSubscription(): void {
		if (this.unsubEntitlement) return;
		let lastSignature: string | null = null;
		this.unsubEntitlement = entitlementStore.subscribe((state) => {
			const nextSignature = LuminaMcpServer.buildEntitlementSignature(state);
			if (lastSignature === null) {
				lastSignature = nextSignature;
				return;
			}
			if (nextSignature === lastSignature) return;
			lastSignature = nextSignature;

			for (const server of this.activeServers) {
				if (server.isConnected()) {
					void server.server.sendToolListChanged().catch(() => {
						// 연결 종료 레이스 시 발생하는 알림 전송 오류 무시
					});
				}
			}
		});
	}

	async start(): Promise<void> {
		this.ensureEntitlementSubscription();
		this.ensureSkillSubscription();
		await this.httpTransport.start(() => this.createMcpServer());
		this.port = this.httpTransport.port; // 실제 바인딩된 포트 반영
	}

	async stop(): Promise<void> {
		this.unsubEntitlement?.();
		this.unsubEntitlement = null;
		this.unsubSkills?.();
		this.unsubSkills = null;
		await this.httpTransport.stop();
		this.activeServers.clear();
	}
}