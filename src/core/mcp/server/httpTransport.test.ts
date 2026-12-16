import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import * as http from 'http';
import * as net from 'net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { HttpTransport, MAX_MCP_BODY_BYTES, isAllowedCorsOrigin, isAllowedHostHeader } from './httpTransport';
import { authenticateRequest } from './auth';

function dispatchRequest(
	transport: HttpTransport,
	opts: {
		method: string;
		url: string;
		headers?: Record<string, string>;
		chunks?: Array<Buffer | string>;
	},
): Promise<{ status: number; headers: Record<string, string>; body: string; resumed: boolean }> {
	return new Promise((resolve) => {
		const internal = transport as unknown as { httpServer: http.Server };
		const reqEmitter = new EventEmitter() as http.IncomingMessage & { resumed: boolean };
		reqEmitter.method = opts.method;
		reqEmitter.url = opts.url;
		reqEmitter.headers = Object.fromEntries(
			Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
		);
		reqEmitter.resumed = false;
		reqEmitter.resume = () => {
			reqEmitter.resumed = true;
			return reqEmitter;
		};

		const resHeaders: Record<string, string> = {};
		let statusCode = 200;
		let responseBody = '';
		const resObj = {
			headersSent: false,
			setHeader(name: string, value: string) {
				resHeaders[name.toLowerCase()] = String(value);
			},
			writeHead(code: number, hdrs?: Record<string, string>) {
				statusCode = code;
				resObj.headersSent = true;
				if (hdrs) {
					for (const [k, v] of Object.entries(hdrs)) {
						resHeaders[k.toLowerCase()] = v;
					}
				}
				return resObj;
			},
			end(chunk?: string | Buffer) {
				if (chunk !== undefined) {
					responseBody += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
				}
				resolve({
					status: statusCode,
					headers: resHeaders,
					body: responseBody,
					resumed: reqEmitter.resumed,
				});
				return resObj;
			},
		};
		const res = resObj as unknown as http.ServerResponse;

		internal.httpServer.emit('request', reqEmitter, res);

		queueMicrotask(() => {
			for (const chunk of opts.chunks ?? []) {
				reqEmitter.emit('data', typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
			}
			reqEmitter.emit('end');
		});
	});
}

describe('HttpTransport security & lifecycle', () => {
	const activeTransports: HttpTransport[] = [];
	const activeBlockers: net.Server[] = [];

	const mockMcpServer = {
		connect: async () => {},
	} as unknown as McpServer;

	afterEach(async () => {
		for (const t of activeTransports.splice(0)) {
			await t.stop();
		}
		for (const s of activeBlockers.splice(0)) {
			await new Promise<void>((resolve) => s.close(() => resolve()));
		}
	});

	it('binds strictly to loopback (127.0.0.1 / ::1) and never 0.0.0.0 or ::', async () => {
		const transport = new HttpTransport(19410, 'secret-token-123');
		activeTransports.push(transport);

		await transport.start(mockMcpServer);

		const internal = transport as unknown as {
			httpServer: http.Server | null;
			ipv6Server: http.Server | null;
		};
		const v4Addr = internal.httpServer?.address() as net.AddressInfo | null;
		expect(v4Addr).not.toBeNull();
		expect(v4Addr?.address).toBe('127.0.0.1');

		if (internal.ipv6Server) {
			const v6Addr = internal.ipv6Server.address() as net.AddressInfo | null;
			expect(v6Addr?.address).toBe('::1');
		}
	});

	it('falls back to the next port when 127.0.0.1 is already in use', async () => {
		const blocker = net.createServer();
		activeBlockers.push(blocker);
		await new Promise<void>((resolve, reject) => {
			blocker.once('error', reject);
			blocker.listen(19420, '127.0.0.1', () => {
				blocker.off('error', reject);
				resolve();
			});
		});

		const transport = new HttpTransport(19420, 'secret-token-123');
		activeTransports.push(transport);

		await transport.start(mockMcpServer);
		expect(transport.port).toBeGreaterThan(19420);
	});

	it('falls back to the next port when binding fails with EACCES (Windows reserved port range)', async () => {
		const originalListen = http.Server.prototype.listen;
		let blockedOnce = false;
		const listenSpy = vi.spyOn(http.Server.prototype, 'listen').mockImplementation(function (
			this: http.Server,
			...args: unknown[]
		) {
			if (!blockedOnce && args[0] === 19425) {
				blockedOnce = true;
				const err = Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:19425'), {
					code: 'EACCES',
				});
				queueMicrotask(() => {
					this.emit('error', err);
				});
				return this;
			}
			return (originalListen as (...a: unknown[]) => http.Server).apply(this, args);
		});

		try {
			const transport = new HttpTransport(19425, 'secret-token-123');
			activeTransports.push(transport);

			await transport.start(mockMcpServer);
			expect(blockedOnce).toBe(true);
			expect(transport.port).toBe(19426);
		} finally {
			listenSpy.mockRestore();
		}
	});

	it('rejects unauthenticated POST requests with 401 before parsing the body', async () => {
		const transport = new HttpTransport(19430, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		// Invalid JSON without auth header must return 401 (auth runs before parseBody), not 400
		const res = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: { 'Content-Type': 'application/json' },
			chunks: ['{malformed-json'],
		});
		expect(res.status).toBe(401);
		expect(res.resumed).toBe(true);
	});

	it('returns 400 for authenticated POST with malformed JSON', async () => {
		const transport = new HttpTransport(19440, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		const res = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Bearer secret-token-123',
			},
			chunks: ['{malformed-json'],
		});
		expect(res.status).toBe(400);
		expect(res.body).toContain('Parse error');
	});

	it('returns 413 when Content-Length exceeds MAX_MCP_BODY_BYTES', async () => {
		const transport = new HttpTransport(19450, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		const res = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Bearer secret-token-123',
				'Content-Length': String(MAX_MCP_BODY_BYTES + 1024),
			},
		});

		expect(res.status).toBe(413);
		expect(res.body).toContain('Payload Too Large');
	});

	it('allows OPTIONS preflight without authentication', async () => {
		const transport = new HttpTransport(19460, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		const res = await dispatchRequest(transport, {
			method: 'OPTIONS',
			url: '/sse',
		});
		expect(res.status).toBe(200);
	});

	it('supports McpServer factory function for multi-session support on /mcp and /sse', async () => {
		let factoryCallCount = 0;
		const transport = new HttpTransport(19470, 'secret-token-123');
		activeTransports.push(transport);

		await transport.start(() => {
			factoryCallCount++;
			return mockMcpServer;
		});

		expect(factoryCallCount).toBe(0);
		// Simulate init Streamable HTTP request on /mcp
		const mcpRes = await dispatchRequest(transport, {
			method: 'POST',
			url: '/mcp',
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Bearer secret-token-123',
			},
			chunks: [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })],
		});
		expect(factoryCallCount).toBe(1);
		expect(mcpRes.status).toBeLessThan(500);

		// Simulate init legacy SSE route request on /sse
		const sseRes = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Bearer secret-token-123',
			},
			chunks: [JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} })],
		});
		expect(factoryCallCount).toBe(2);
		expect(sseRes.status).toBeLessThan(500);
	});

	it('handles /mcp initialize, session follow-up, and rejects unknown paths with 404', async () => {
		const transport = new HttpTransport(19475, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		const notFound1 = await dispatchRequest(transport, {
			method: 'POST',
			url: '/mcp-extra',
			headers: { Authorization: 'Bearer secret-token-123' },
		});
		expect(notFound1.status).toBe(404);

		const notFound2 = await dispatchRequest(transport, {
			method: 'GET',
			url: '/other',
			headers: { Authorization: 'Bearer secret-token-123' },
		});
		expect(notFound2.status).toBe(404);

		const missingSession = await dispatchRequest(transport, {
			method: 'GET',
			url: '/mcp',
			headers: { Authorization: 'Bearer secret-token-123' },
		});
		expect(missingSession.status).toBe(400);

		const unknownSession = await dispatchRequest(transport, {
			method: 'DELETE',
			url: '/mcp',
			headers: {
				Authorization: 'Bearer secret-token-123',
				'Mcp-Session-Id': 'non-existent-session',
			},
		});
		expect(unknownSession.status).toBe(404);
	});

	it('authenticateRequest rejects empty authToken', () => {
		const fakeReq = {
			headers: { authorization: 'Bearer ' },
		} as unknown as http.IncomingMessage;
		expect(authenticateRequest(fakeReq, '')).toBe(false);
	});

	it('isAllowedCorsOrigin allows Obsidian and loopback origins while rejecting external or spoofed origins', () => {
		expect(isAllowedCorsOrigin('app://obsidian.md')).toBe(true);
		expect(isAllowedCorsOrigin('capacitor://localhost')).toBe(true);
		expect(isAllowedCorsOrigin('http://localhost:3000')).toBe(true);
		expect(isAllowedCorsOrigin('https://127.0.0.1:8443')).toBe(true);
		expect(isAllowedCorsOrigin('http://[::1]:5173')).toBe(true);

		expect(isAllowedCorsOrigin('https://evil.com')).toBe(false);
		expect(isAllowedCorsOrigin('http://localhost.evil.com')).toBe(false);
		expect(isAllowedCorsOrigin('null')).toBe(false);
		expect(isAllowedCorsOrigin('file://')).toBe(false);
	});

	it('allows requests from whitelisted origins with matching CORS headers and blocks disallowed origins with 403', async () => {
		const transport = new HttpTransport(19480, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		const allowedRes = await dispatchRequest(transport, {
			method: 'OPTIONS',
			url: '/sse',
			headers: { Origin: 'app://obsidian.md' },
		});
		expect(allowedRes.status).toBe(200);
		expect(allowedRes.headers['access-control-allow-origin']).toBe('app://obsidian.md');
		expect(allowedRes.headers['vary']).toBe('Origin');

		const blockedOptions = await dispatchRequest(transport, {
			method: 'OPTIONS',
			url: '/sse',
			headers: { Origin: 'https://evil.com' },
		});
		expect(blockedOptions.status).toBe(403);
		expect(blockedOptions.headers['access-control-allow-origin']).toBeUndefined();

		const blockedPost = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: {
				Origin: 'http://localhost.evil.com',
				Authorization: 'Bearer secret-token-123',
			},
		});
		expect(blockedPost.status).toBe(403);
		expect(blockedPost.resumed).toBe(true);
		expect(blockedPost.headers['access-control-allow-origin']).toBeUndefined();

		const noOriginRes = await dispatchRequest(transport, {
			method: 'OPTIONS',
			url: '/sse',
		});
		expect(noOriginRes.status).toBe(200);
		expect(noOriginRes.headers['access-control-allow-origin']).toBeUndefined();
	});

	it('isAllowedHostHeader allows loopback hosts only and rejects DNS rebinding / spoofed hosts', () => {
		expect(isAllowedHostHeader(undefined)).toBe(true);
		expect(isAllowedHostHeader('localhost')).toBe(true);
		expect(isAllowedHostHeader('localhost:3000')).toBe(true);
		expect(isAllowedHostHeader('127.0.0.1:8080')).toBe(true);
		expect(isAllowedHostHeader('[::1]:3000')).toBe(true);

		expect(isAllowedHostHeader('evil.com:3000')).toBe(false);
		expect(isAllowedHostHeader('localhost.evil.com')).toBe(false);
		expect(isAllowedHostHeader('evil.com@localhost:3000')).toBe(false);
		expect(isAllowedHostHeader('')).toBe(false);
		expect(isAllowedHostHeader('localhost:99999')).toBe(false);
		expect(isAllowedHostHeader(['localhost:3000'])).toBe(false);
	});

	it('rejects requests with disallowed Host header with 403', async () => {
		const transport = new HttpTransport(19490, 'secret-token-123');
		activeTransports.push(transport);
		await transport.start(mockMcpServer);

		const allowedRes = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: {
				Host: '127.0.0.1:19490',
				Authorization: 'Bearer secret-token-123',
			},
			chunks: ['{malformed'],
		});
		expect(allowedRes.status).toBe(400);

		const blockedHostRes = await dispatchRequest(transport, {
			method: 'POST',
			url: '/sse',
			headers: {
				Host: 'evil.com:19490',
				Authorization: 'Bearer secret-token-123',
			},
		});
		expect(blockedHostRes.status).toBe(403);
		expect(blockedHostRes.resumed).toBe(true);
		expect(blockedHostRes.body).toContain('Host not allowed');
	});
});
