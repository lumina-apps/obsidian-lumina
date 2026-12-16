import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LuminaMcpClient } from './mcpClient';
import type { McpServerConfig } from '../../shared/types/settings.types';

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@modelcontextprotocol/sdk/client/streamableHttp.js')>();
	return {
		...actual,
		StreamableHTTPClientTransport: vi.fn(actual.StreamableHTTPClientTransport),
	};
});

describe('LuminaMcpClient', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('disconnect 호출 시 transport.close()가 에러를 던져도 transport 참조를 null로 정리한다', async () => {
		const config: McpServerConfig = {
			id: 'test-server',
			name: 'Test Server',
			transport: 'streamable-http',
			url: 'http://localhost:3000/sse',
			enabled: true,
			status: 'connected',
		};

		const client = new LuminaMcpClient(config);

		// transport mock 설정
		const mockTransport = {
			close: vi.fn().mockRejectedValue(new Error('Network error on closing socket')),
		};
		// private transport 주입
		(client as any).transport = mockTransport;

		// disconnect 호출 시 예외를 던져도 정상적으로 catch되거나 throw되더라도 transport는 null이어야 함
		await expect(client.disconnect()).rejects.toThrow('Network error on closing socket');

		// finally에 의해 transport가 null로 초기화되었는지 검증
		expect((client as any).transport).toBeNull();
	});

	it('정상적인 transport.close() 시 transport가 null로 정리된다', async () => {
		const config: McpServerConfig = {
			id: 'test-server',
			name: 'Test Server',
			transport: 'streamable-http',
			url: 'http://localhost:3000/sse',
			enabled: true,
			status: 'connected',
		};

		const client = new LuminaMcpClient(config);

		const mockTransport = {
			close: vi.fn().mockResolvedValue(undefined),
		};
		(client as any).transport = mockTransport;

		await client.disconnect();
		expect((client as any).transport).toBeNull();
		expect(mockTransport.close).toHaveBeenCalledTimes(1);
	});

	it('callTool 실행 중 Session not found 발생 시 자동 재연결 후 1회 재시도한다', async () => {
		const config: McpServerConfig = {
			id: 'test-server',
			name: 'Test Server',
			transport: 'streamable-http',
			url: 'http://localhost:3000/sse',
			enabled: true,
			status: 'connected',
		};

		const client = new LuminaMcpClient(config);

		const mockClientSdk = {
			callTool: vi.fn()
				.mockRejectedValueOnce(new Error('Session not found: invalid session'))
				.mockResolvedValueOnce({ content: [{ type: 'text', text: 'success' }] }),
		};
		(client as any).client = mockClientSdk;

		const disconnectSpy = vi.spyOn(client, 'disconnect').mockResolvedValue(undefined);
		const connectSpy = vi.spyOn(client, 'connect').mockResolvedValue(undefined);

		const result = await client.callTool('read_note', { path: 'test.md' });

		expect(disconnectSpy).toHaveBeenCalledTimes(1);
		expect(connectSpy).toHaveBeenCalledTimes(1);
		expect(mockClientSdk.callTool).toHaveBeenCalledTimes(2);
		expect(result).toEqual({ content: [{ type: 'text', text: 'success' }] });
	});

	it('connect()는 http/https 이외의 프로토콜 URL을 거부한다', async () => {
		const config: McpServerConfig = {
			id: 'bad-proto',
			name: 'Bad Protocol Server',
			transport: 'streamable-http',
			url: 'file:///etc/passwd',
			enabled: true,
			status: 'disconnected',
		};

		const client = new LuminaMcpClient(config);
		await expect(client.connect()).rejects.toThrow('Unsupported MCP server protocol: file:');
	});

	describe('StreamableHTTPClientTransport 연결 및 보안 검증', () => {
		it('connect()는 StreamableHTTPClientTransport로 연결하며 인증 헤더와 redirectPolicy를 전달한다', async () => {
			const client = new LuminaMcpClient({
				id: 'streamable-http-server',
				name: 'Streamable HTTP Server',
				transport: 'streamable-http',
				url: 'https://mcp.example.com:8443/mcp',
				authToken: 'secret-token',
				enabled: true,
				status: 'disconnected',
			});

			const mockSdkClient = {
				connect: vi.fn().mockResolvedValueOnce(undefined),
				listTools: vi.fn().mockResolvedValue({ tools: [{ name: 'read_note', inputSchema: { type: 'object' } }] }),
			};
			(client as unknown as { client: typeof mockSdkClient }).client = mockSdkClient;

			await client.connect();

			expect(StreamableHTTPClientTransport).toHaveBeenCalledTimes(1);
			const [httpUrl, httpOpts] = vi.mocked(StreamableHTTPClientTransport).mock.calls[0];
			expect(httpUrl.href).toBe('https://mcp.example.com:8443/mcp');
			expect(httpOpts).toEqual({
				redirectPolicy: 'same-origin',
				requestInit: {
					headers: { Authorization: 'Bearer secret-token' },
				},
			});
			expect(client.availableTools).toHaveLength(1);
		});

		it('StreamableHTTPClientTransport 연결 실패 시 에러를 그대로 전파한다', async () => {
			const client = new LuminaMcpClient({
				id: 'streamable-http-fail',
				name: 'Failing Server',
				transport: 'streamable-http',
				url: 'https://mcp.example.com:8443/mcp',
				enabled: true,
				status: 'disconnected',
			});

			const mockSdkClient = {
				connect: vi.fn().mockRejectedValueOnce(new Error('405 Method Not Allowed')),
				listTools: vi.fn(),
			};
			(client as unknown as { client: typeof mockSdkClient }).client = mockSdkClient;

			await expect(client.connect()).rejects.toThrow('405 Method Not Allowed');
			expect(StreamableHTTPClientTransport).toHaveBeenCalledTimes(1);
			expect(mockSdkClient.listTools).not.toHaveBeenCalled();
		});
	});
});

