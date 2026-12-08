import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { requestUrl } from 'obsidian';
import { debugLogger } from '../../shared/debugLogger';
import { normalizeError } from '../../shared/utils/errorUtils';
import type { McpServerConfig } from '../../shared/types/settings.types';
import { SafeJsonSchemaValidator } from './safeValidator';

export interface McpTool {
	name: string;
	description?: string;
	inputSchema: {
		type: 'object';
		properties?: Record<string, unknown>;
		required?: string[];
	};
	_serverId?: string;
	_serverName?: string;
}

export class LuminaMcpClient {
	private client: Client;
	private transport: Transport | null = null;
	public config: McpServerConfig;
	public availableTools: McpTool[] = [];

	constructor(config: McpServerConfig) {
		this.config = config;
		this.client = new Client({
			name: 'Lumina',
			version: '1.0.0'
		}, {
			capabilities: {},
			jsonSchemaValidator: new SafeJsonSchemaValidator()
		});
	}

	async connect(): Promise<void> {
		const url = this.config.url;
		if (!url) throw new Error(`URL is required for transport (Server: ${this.config.name})`);
		const urlObj = new URL(url);
		if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
			throw new Error(`Unsupported MCP server protocol: ${urlObj.protocol}`);
		}
		
		// 1. Streamable HTTP 먼저 시도 (대부분의 최신 MCP 서버)
		try {
			await this._connectStreamableHttp(urlObj);
		} catch (streamErr) {
			debugLogger.logDebug(
				'mcp',
				`Streamable HTTP connect failed for ${this.config.name}, falling back to SSE: ${streamErr instanceof Error ? streamErr.message : String(streamErr)}`,
			);
			// 2. 실패 시 SSE로 폴백 (레거시 SSE-only 서버 대응)
			await this._connectSse(urlObj);
		}

		await this.refreshTools();
	}

	private async _connectStreamableHttp(urlObj: URL): Promise<void> {
		const opts: import('@modelcontextprotocol/sdk/client/streamableHttp.js').StreamableHTTPClientTransportOptions = {};
		if (this.config.authToken) {
			opts.requestInit = {
				headers: { Authorization: `Bearer ${this.config.authToken}` }
			};
		}
		this.transport = new StreamableHTTPClientTransport(urlObj, opts);
		await this.client.connect(this.transport);
	}

	/**
	 * Connect via SSE transport using Obsidian's requestUrl API.
	 * 
	 * MCP SSE protocol:
	 * 1. GET to SSE endpoint → server responds with `event: endpoint` / `data: <session_url>`
	 * 2. All subsequent POSTs go to <base_url> + <session_url>
	 */
	private async _connectSse(urlObj: URL): Promise<void> {
		const authHeaders: Record<string, string> = {};
		if (this.config.authToken) {
			authHeaders['Authorization'] = `Bearer ${this.config.authToken}`;
		}

		// Step 1: GET to SSE endpoint using Obsidian's requestUrl
		const response = await requestUrl({
			url: urlObj.href,
			method: 'GET',
			headers: {
				'Accept': 'text/event-stream',
				...authHeaders,
			},
		});

		if (response.status < 200 || response.status >= 300) {
			throw new Error(`SSE connection failed: ${response.status}`);
		}

		// Step 2: Parse SSE text to get the session endpoint URL
		const sessionUrl = this._parseSseEndpoint(response.text, urlObj);

		// Step 3: Connect to the resolved session URL via StreamableHTTPClientTransport
		await this._connectStreamableHttp(sessionUrl);
	}

	/**
	 * Parse SSE text to extract `event: endpoint` / `data: <url>`.
	 * Returns the resolved session URL.
	 */
	private _parseSseEndpoint(body: string, baseUrl: URL): URL {
		// Split by double newlines (SSE event boundary), normalizing CRLF to LF
		const events = body.replace(/\r\n/g, '\n').split('\n\n');

		for (const event of events) {
			const eventType = this._parseSseField(event, 'event');
			const data = this._parseSseField(event, 'data');
			
			if (eventType === 'endpoint' && data) {
				let sessionUrl: URL;
				try {
					sessionUrl = new URL(data.trim(), baseUrl.origin);
				} catch {
					throw new Error('Invalid SSE endpoint URL');
				}
				// 허용되지 않은 프로토콜 및 타 출처(Origin)로의 토큰 유출·SSRF 차단
				if (sessionUrl.protocol !== 'http:' && sessionUrl.protocol !== 'https:') {
					throw new Error(`SSE endpoint protocol not allowed: ${sessionUrl.protocol}`);
				}
				if (sessionUrl.origin !== baseUrl.origin) {
					throw new Error(`SSE endpoint origin mismatch: expected ${baseUrl.origin}, got ${sessionUrl.origin}`);
				}
				return sessionUrl;
			}
		}

		throw new Error('SSE response ended without receiving an endpoint event');
	}

	/**
	 * Parse a single field line from an SSE event.
	 * SSE format: "field:value" or "field: value"
	 */
	private _parseSseField(eventText: string, field: string): string | null {
		const lines = eventText.split('\n');
		for (const line of lines) {
			if (line.startsWith(`${field}:`)) {
				return line.slice(field.length + 1).trim();
			}
			if (line.startsWith(`${field}: `)) {
				return line.slice(field.length + 2).trim();
			}
		}
		return null;
	}

	async refreshTools(): Promise<void> {
		try {
			const response = await this.client.listTools();
			this.availableTools = response.tools;
		} catch (error) {
			debugLogger.logError('mcp', normalizeError(error, `Failed to list tools for ${this.config.name}: ${error}`));
			this.availableTools = [];
		}
	}

	async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
		const execute = () =>
			this.client.callTool(
				{ name, arguments: args ?? {} },
				undefined,
				{
					// MCP 툴 실행 타임아웃: 5분 (1시간 → 5분으로 축소)
					// abort signal이 주어지면 취소 시 즉시 AbortError 발생
					timeout: 5 * 60 * 1000,
					...(signal ? { signal } : {}),
				},
			);

		try {
			return await execute();
		} catch (error) {
			const errStr = String(error);
			const isSessionError =
				errStr.includes('Session not found') ||
				errStr.includes('404') ||
				errStr.includes('Connection closed') ||
				errStr.includes('not connected');

			if (isSessionError && !signal?.aborted) {
				debugLogger.logSystem('mcp', `LuminaMcpClient: Session lost for ${this.config.name}. Attempting reconnect...`);
				try {
					await this.disconnect();
					await this.connect();
					return await execute();
				} catch (reconnectErr) {
					debugLogger.logError('mcp', normalizeError(reconnectErr, `Reconnect failed for ${this.config.name}: ${reconnectErr}`));
				}
			}
			throw error;
		}
	}

	async disconnect(): Promise<void> {
		if (this.transport) {
			try {
				await this.transport.close();
			} finally {
				this.transport = null;
			}
		}
	}
}