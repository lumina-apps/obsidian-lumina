import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { resetEntitlementState, setReleasedFeatures } from '../../../core/store/entitlementStore';
import { debugLogger } from '../../../shared/debugLogger';

// main.ts 정적 임포트 시 무거운 UI/워커/차트 의존성 격리
vi.mock('../../chat/chatView', () => ({ ChatView: class {}, CHAT_VIEW_TYPE: 'lumina-chat' }));
vi.mock('../../debug/debugView', () => ({ DebugView: class {}, DEBUG_VIEW_TYPE: 'lumina-debug-panel' }));
vi.mock('../../graph/graphView', () => ({ GraphView: class {}, GRAPH_VIEW_TYPE: 'lumina-graph' }));
vi.mock('../../chat/split/splitChatView', () => ({ SplitChatView: class {}, SPLIT_CHAT_VIEW_TYPE: 'lumina-split-chat' }));
vi.mock('../../batch/batchStudioView', () => ({ BatchStudioView: class {}, BATCH_STUDIO_VIEW_TYPE: 'lumina-batch-studio' }));
vi.mock('../../health/vaultHealthView', () => ({ VaultHealthView: class {}, VAULT_HEALTH_VIEW_TYPE: 'lumina-vault-health' }));
vi.mock('../ui/SourceCaptureView', () => ({ SourceCaptureView: class {}, SOURCE_CAPTURE_VIEW_TYPE: 'lumina-source-capture' }));

import LuminaPlugin from '../../../main';

interface ProtocolTestablePlugin {
	_unloaded: boolean;
	app: {
		workspace: {
			onLayoutReady: (cb: () => void) => void;
		};
	};
	ensureSourceCaptureManager: () => Promise<{
		openCaptureModal: (opts?: { initialUrl?: string }) => void;
		openStudioView: (opts?: { initialUrl?: string }) => Promise<void>;
	} | null>;
	handleCaptureProtocol: (params: Record<string, string>) => Promise<void>;
}

function createProtocolHost(overrides?: {
	unloaded?: boolean;
	onLayoutReady?: (cb: () => void) => void;
	manager?: {
		openCaptureModal: ReturnType<typeof vi.fn>;
		openStudioView: ReturnType<typeof vi.fn>;
	} | null;
}): {
	host: ProtocolTestablePlugin;
	ensureSpy: ReturnType<typeof vi.fn>;
	openModalSpy: ReturnType<typeof vi.fn>;
	openStudioSpy: ReturnType<typeof vi.fn>;
} {
	const openModalSpy = overrides?.manager?.openCaptureModal ?? vi.fn();
	const openStudioSpy = overrides?.manager?.openStudioView ?? vi.fn().mockResolvedValue(undefined);
	const managerObj =
		overrides && 'manager' in overrides && overrides.manager === null
			? null
			: { openCaptureModal: openModalSpy, openStudioView: openStudioSpy };
	const ensureSpy = vi.fn().mockResolvedValue(managerObj);

	const instance = Object.create(LuminaPlugin.prototype) as ProtocolTestablePlugin;
	instance._unloaded = overrides?.unloaded ?? false;
	instance.app = {
		workspace: {
			onLayoutReady: overrides?.onLayoutReady ?? ((cb) => cb()),
		},
	};
	instance.ensureSourceCaptureManager = ensureSpy;

	return { host: instance, ensureSpy, openModalSpy, openStudioSpy };
}

describe('main.ts handleCaptureProtocol (obsidian://lumina-capture)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetEntitlementState();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('플러그인이 언로드되었거나 source-capture 권한이 없으면 즉시 반환한다', async () => {
		const { host: unloadedHost, ensureSpy: unloadedEnsure } = createProtocolHost({ unloaded: true });
		await unloadedHost.handleCaptureProtocol({ url: 'https://example.com/article' });
		expect(unloadedEnsure).not.toHaveBeenCalled();

		setReleasedFeatures([]);
		const { host: lockedHost, ensureSpy: lockedEnsure } = createProtocolHost();
		await lockedHost.handleCaptureProtocol({ url: 'https://example.com/article' });
		expect(lockedEnsure).not.toHaveBeenCalled();
	});

	it('비정상 스킴(file:, javascript:)이나 파싱 불가 URL은 경고를 기록하고 매니저를 열지 않고 차단한다', async () => {
		const warnSpy = vi.spyOn(debugLogger, 'logWarn').mockImplementation(() => {});
		const { host, ensureSpy } = createProtocolHost();

		await host.handleCaptureProtocol({ url: 'file:///etc/passwd' });
		await host.handleCaptureProtocol({ url: 'javascript:alert(1)' });

		expect(warnSpy).toHaveBeenCalledTimes(2);
		expect(ensureSpy).not.toHaveBeenCalled();
	});

	it('유효한 URL과 기본 모드 요청 시 레이아웃 준비 후 Quick Capture 모달을 연다', async () => {
		const { host, ensureSpy, openModalSpy, openStudioSpy } = createProtocolHost();

		await host.handleCaptureProtocol({ url: '  https://example.com/post?a=1  ' });

		expect(ensureSpy).toHaveBeenCalledTimes(1);
		expect(openModalSpy).toHaveBeenCalledTimes(1);
		expect(openModalSpy).toHaveBeenCalledWith({ initialUrl: 'https://example.com/post?a=1' });
		expect(openStudioSpy).not.toHaveBeenCalled();
	});

	it('mode=studio 파라미터가 주어지면 openStudioView로 라우팅한다', async () => {
		const { host, openModalSpy, openStudioSpy } = createProtocolHost();

		await host.handleCaptureProtocol({
			url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
			mode: 'studio',
		});

		expect(openStudioSpy).toHaveBeenCalledTimes(1);
		expect(openStudioSpy).toHaveBeenCalledWith({
			initialUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
		});
		expect(openModalSpy).not.toHaveBeenCalled();
	});

	it('url 파라미터가 비어 있으면 initialUrl=undefined로 모달을 연다', async () => {
		const { host, openModalSpy } = createProtocolHost();

		await host.handleCaptureProtocol({});

		expect(openModalSpy).toHaveBeenCalledTimes(1);
		expect(openModalSpy).toHaveBeenCalledWith({ initialUrl: undefined });
	});

	it('onLayoutReady 대기 중 플러그인이 언로드되면 매니저 초기화와 모달 오픈을 중단한다', async () => {
		const holder: { cb: (() => void) | null } = { cb: null };
		const { host, ensureSpy, openModalSpy } = createProtocolHost({
			onLayoutReady: (cb) => {
				holder.cb = cb;
			},
		});

		const pending = host.handleCaptureProtocol({ url: 'https://example.com/cold-start' });
		host._unloaded = true;
		holder.cb?.();
		await pending;

		expect(ensureSpy).not.toHaveBeenCalled();
		expect(openModalSpy).not.toHaveBeenCalled();
	});
});
