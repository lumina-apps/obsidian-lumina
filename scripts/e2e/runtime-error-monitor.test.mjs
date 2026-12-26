import test from 'node:test';
import assert from 'node:assert/strict';
import {
	createRuntimeErrorMonitor,
	isLuminaRuntimeError,
	isUnattributedRuntimeError,
} from './runtime-error-monitor.mjs';

function createMockCdpClient() {
	const listeners = new Map();
	const sent = [];
	const browserBuffer = [];
	let installed = false;

	return {
		sent,
		browserBuffer,
		get isInstalled() {
			return installed;
		},
		onEvent(method, handler) {
			if (!listeners.has(method)) listeners.set(method, new Set());
			listeners.get(method).add(handler);
		},
		offEvent(method, handler) {
			listeners.get(method)?.delete(handler);
		},
		emit(method, params) {
			for (const h of listeners.get(method) || []) {
				h(params);
			}
		},
		listenerCount(method) {
			return listeners.get(method)?.size || 0;
		},
		async send(method, params) {
			sent.push({ method, params });
			return {};
		},
		async evaluate(expr) {
			if (expr.includes('window.__luminaE2ERuntimeErrors = []')) {
				installed = true;
				return undefined;
			}
			if (expr.includes('buf.splice(0, buf.length)')) {
				return browserBuffer.splice(0, browserBuffer.length);
			}
			if (expr.includes('delete window.__luminaE2ERuntimeErrors')) {
				installed = false;
				return undefined;
			}
			return undefined;
		},
	};
}

test('isLuminaRuntimeError classifies lumina vs external/core errors accurately', () => {
	assert.equal(
		isLuminaRuntimeError({
			source: 'exceptionThrown',
			message: 'TypeError: x is undefined',
			url: 'plugin:lumina',
		}),
		true,
	);
	assert.equal(
		isLuminaRuntimeError({
			source: 'unhandledrejection',
			message: 'boom',
			stack: 'Error: boom\n    at fn (app://obsidian.md/plugins/lumina/main.js:10:2)',
		}),
		true,
	);
	assert.equal(
		isLuminaRuntimeError({
			source: 'exceptionThrown',
			message: 'Error',
			stackFrames: [{ url: 'obsidian-lumina/src/main.ts', functionName: 'init' }],
		}),
		true,
	);
	assert.equal(
		isLuminaRuntimeError({
			source: 'exceptionThrown',
			message: 'Evaluation Exception: expected test error',
			url: 'plugin:lumina',
		}),
		false,
	);
	assert.equal(
		isLuminaRuntimeError({
			source: 'exceptionThrown',
			message: 'Third party boom',
			url: 'plugin:dataview',
			stack: 'at eval (plugin:dataview:1:1)',
		}),
		false,
	);
	assert.equal(
		isLuminaRuntimeError({
			source: 'exceptionThrown',
			message: 'Obsidian core minor error',
			url: 'app://obsidian.md/app.js',
		}),
		false,
	);
});

test('createRuntimeErrorMonitor collects Runtime.exceptionThrown, unhandledrejection, deduplicates, and supports withExpectedError', async () => {
	const client = createMockCdpClient();
	const monitor = createRuntimeErrorMonitor(client);

	await monitor.start();
	assert.equal(client.sent[0].method, 'Runtime.enable');
	assert.equal(client.isInstalled, true);
	assert.equal(client.listenerCount('Runtime.exceptionThrown'), 1);

	monitor.setCurrentSuite('Core Chat');
	client.emit('Runtime.exceptionThrown', {
		exceptionDetails: {
			text: 'Uncaught',
			url: 'plugin:lumina',
			exception: { description: 'TypeError: cannot read foo\n    at ChatPanel (plugin:lumina:10:5)' },
			stackTrace: { callFrames: [{ url: 'plugin:lumina', functionName: 'ChatPanel' }] },
		},
	});
	// 중복 예외
	client.emit('Runtime.exceptionThrown', {
		exceptionDetails: {
			text: 'Uncaught',
			url: 'plugin:lumina',
			exception: { description: 'TypeError: cannot read foo\n    at ChatPanel (plugin:lumina:10:5)' },
			stackTrace: { callFrames: [{ url: 'plugin:lumina', functionName: 'ChatPanel' }] },
		},
	});
	// 외부 에러
	client.emit('Runtime.exceptionThrown', {
		exceptionDetails: {
			text: 'External err',
			url: 'app://obsidian.md/app.js',
			exception: { description: 'Error: core hiccup' },
		},
	});

	// withExpectedError 범위 내 예상 예외 억제 vs 비매칭 예외 수집
	await monitor.withExpectedError(/Expected 403/, async () => {
		client.emit('Runtime.exceptionThrown', {
			exceptionDetails: {
				text: 'Expected 403',
				url: 'plugin:lumina',
				exception: { description: 'Error: Expected 403 mock' },
			},
		});
		client.emit('Runtime.exceptionThrown', {
			exceptionDetails: {
				text: 'Unexpected crash',
				url: 'plugin:lumina',
				exception: { description: 'ReferenceError: Unexpected crash' },
			},
		});
	});

	// 브라우저 unhandledrejection 버퍼 추가
	client.browserBuffer.push({
		source: 'unhandledrejection',
		message: 'Async Svelte boom',
		stack: 'Error: Async Svelte boom\n    at update (plugins/lumina/main.js:55:1)',
		url: '',
	});
	// 스택 없는 문자열 rejection -> unattributedErrors 로 분류되어야 함
	client.browserBuffer.push({
		source: 'unhandledrejection',
		message: 'string rejection',
		stack: '',
		url: '',
	});

	const collected = await monitor.collect();
	assert.equal(collected.luminaErrors.length, 3);
	assert.equal(collected.unattributedErrors.length, 1);
	assert.equal(collected.unattributedErrors[0].message, 'string rejection');
	assert.equal(collected.unattributedErrors[0].suite, 'Core Chat');
	assert.equal(collected.externalErrors.length, 1);
	assert.equal(collected.luminaErrors[0].suite, 'Core Chat');
	assert.equal(collected.luminaErrors[2].source, 'unhandledrejection');

	await monitor.stop();
	assert.equal(client.listenerCount('Runtime.exceptionThrown'), 0);
	assert.equal(client.isInstalled, false);
});

test('isUnattributedRuntimeError detects stackless rejections while excluding Obsidian core and third-party plugins', () => {
	assert.equal(
		isUnattributedRuntimeError({
			source: 'unhandledrejection',
			message: 'plain string rejection',
			stack: '',
			url: '',
		}),
		true,
	);
	assert.equal(
		isUnattributedRuntimeError({
			source: 'unhandledrejection',
			message: '{"code":500}',
			stack: '',
			url: '',
		}),
		true,
	);
	assert.equal(
		isUnattributedRuntimeError({
			source: 'exceptionThrown',
			message: 'Obsidian core minor error',
			url: 'app://obsidian.md/app.js',
		}),
		false,
	);
	assert.equal(
		isUnattributedRuntimeError({
			source: 'exceptionThrown',
			message: 'Third party boom',
			url: 'plugin:dataview',
		}),
		false,
	);
	assert.equal(
		isUnattributedRuntimeError({
			source: 'exceptionThrown',
			message: 'Lumina boom',
			url: 'plugin:lumina',
		}),
		false,
	);
});

test('createRuntimeErrorMonitor suppresses matching unattributed rejection with withExpectedError', async () => {
	const client = createMockCdpClient();
	const monitor = createRuntimeErrorMonitor(client);
	await monitor.start();
	monitor.setCurrentSuite('Expected Test');

	await monitor.withExpectedError(/expected-stackless/, async () => {
		client.browserBuffer.push({
			source: 'unhandledrejection',
			message: 'expected-stackless',
			stack: '',
			url: '',
		});
		const during = await monitor.collect();
		assert.equal(during.unattributedErrors.length, 0);
	});

	await monitor.stop();
});

test('createRuntimeErrorMonitor does not poison dedup seenKeys with suppressed errors', async () => {
	const client = createMockCdpClient();
	const monitor = createRuntimeErrorMonitor(client);
	await monitor.start();
	monitor.setCurrentSuite('Dedup Regression');

	await monitor.withExpectedError(/Expected 403 mock/, async () => {
		client.emit('Runtime.exceptionThrown', {
			exceptionDetails: {
				text: 'Expected 403 mock',
				url: 'plugin:lumina',
				exception: { description: 'Error: Expected 403 mock' },
			},
		});
	});

	// 억제 블록 종료 후 동일 시그니처의 예외가 다시 발생하면 실제 에러로 수집되어야 함
	client.emit('Runtime.exceptionThrown', {
		exceptionDetails: {
			text: 'Expected 403 mock',
			url: 'plugin:lumina',
			exception: { description: 'Error: Expected 403 mock' },
		},
	});

	const collected = await monitor.collect();
	assert.equal(collected.luminaErrors.length, 1);
	assert.ok(collected.luminaErrors[0].message.includes('Expected 403 mock'));

	await monitor.stop();
});
