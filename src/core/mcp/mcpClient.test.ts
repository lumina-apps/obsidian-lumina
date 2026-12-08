import { describe, it, expect, vi } from 'vitest';
import { LuminaMcpClient } from './mcpClient';
import type { McpServerConfig } from '../../shared/types/settings.types';

describe('LuminaMcpClient', () => {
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

	describe('_parseSseEndpoint Origin 및 프로토콜 검증', () => {
		const createClient = () =>
			new LuminaMcpClient({
				id: 'sse-test',
				name: 'SSE Test',
				transport: 'sse',
				url: 'https://mcp.example.com:8443/sse',
				enabled: true,
				status: 'disconnected',
			});

		const parseEndpoint = (client: LuminaMcpClient, body: string, baseUrl: URL): URL => {
			const internal = client as unknown as {
				_parseSseEndpoint: (b: string, u: URL) => URL;
			};
			return internal._parseSseEndpoint(body, baseUrl);
		};

		it('상대 경로 엔드포인트는 baseUrl.origin 기준으로 정상 해석한다', () => {
			const client = createClient();
			const baseUrl = new URL('https://mcp.example.com:8443/sse');
			const resolved = parseEndpoint(client, 'event: endpoint\ndata: /message?sessionId=abc\n\n', baseUrl);
			expect(resolved.href).toBe('https://mcp.example.com:8443/message?sessionId=abc');
		});

		it('동일 Origin의 절대 URL 엔드포인트는 허용한다', () => {
			const client = createClient();
			const baseUrl = new URL('https://mcp.example.com:8443/sse');
			const resolved = parseEndpoint(
				client,
				'event: endpoint\ndata: https://mcp.example.com:8443/message?id=1\n\n',
				baseUrl,
			);
			expect(resolved.href).toBe('https://mcp.example.com:8443/message?id=1');
		});

		it('외부 Origin, 프로토콜 상대 URL, 타 포트, 비-HTTP 프로토콜을 즉시 거부한다', () => {
			const client = createClient();
			const baseUrl = new URL('https://mcp.example.com:8443/sse');

			expect(() =>
				parseEndpoint(client, 'event: endpoint\ndata: https://evil.com/steal\n\n', baseUrl),
			).toThrow('SSE endpoint origin mismatch');

			expect(() =>
				parseEndpoint(client, 'event: endpoint\ndata: //evil.com/steal\n\n', baseUrl),
			).toThrow('SSE endpoint origin mismatch');

			expect(() =>
				parseEndpoint(client, 'event: endpoint\ndata: http://localhost:9999/internal\n\n', baseUrl),
			).toThrow('SSE endpoint origin mismatch');

			expect(() =>
				parseEndpoint(client, 'event: endpoint\ndata: https://mcp.example.com:9443/other-port\n\n', baseUrl),
			).toThrow('SSE endpoint origin mismatch');

			expect(() =>
				parseEndpoint(client, 'event: endpoint\ndata: file:///etc/passwd\n\n', baseUrl),
			).toThrow('SSE endpoint protocol not allowed');

			expect(() =>
				parseEndpoint(client, 'event: endpoint\ndata: javascript:alert(1)\n\n', baseUrl),
			).toThrow('SSE endpoint protocol not allowed');
		});
	});
});

