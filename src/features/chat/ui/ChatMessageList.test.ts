import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { MarkdownRenderer, type App } from 'obsidian';
import type LuminaPlugin from '../../../main';
import type { IndexingState } from '../../../shared/types/rag.types';
import { tStore } from '../../../shared/locales/index';
import type { UIChatMessage } from '../../../shared/types/chat.types';
import ChatMessageList from './ChatMessageList.svelte';

/**
 * ChatMessageList 컴포넌트 상태 전이(빈 상태, RAG 배너, 메시지 목록) 단위 테스트.
 */
describe('ChatMessageList.svelte', () => {
	let container: HTMLDivElement;
	let mounted: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.spyOn(MarkdownRenderer, 'render').mockResolvedValue(undefined);
		container = document.createElement('div');
		document.body.appendChild(container);
	});

	afterEach(() => {
		if (mounted) {
			void unmount(mounted);
			mounted = null;
		}
		container.remove();
		vi.restoreAllMocks();
	});

	function createMockPlugin(): LuminaPlugin {
		const app = {
			vault: {
				getAbstractFileByPath: vi.fn(() => null),
			},
			workspace: {},
		} as unknown as App;
		return { app } as unknown as LuminaPlugin;
	}

	function createBaseProps(overrides?: Record<string, unknown>) {
		const indexingState: IndexingState = {
			status: 'idle',
			totalFiles: 0,
			processedFiles: 0,
		};
		return {
			plugin: createMockPlugin(),
			isRagEnabled: false,
			showIndexingIndicator: false,
			indexingState,
			indexingProgress: 0,
			estimatedTimeRemaining: null as number | null,
			tStore,
			messages: [] as UIChatMessage[],
			hasProvider: true,
			sendHint: 'Enter to send',
			messagesEl: null as HTMLElement | null,
			handleMessagesScroll: vi.fn(),
			handleEditMessage: vi.fn(async () => undefined),
			handleRegenerate: vi.fn(async () => undefined),
			openSettingsToTab: vi.fn(),
			...overrides,
		};
	}

	it('프로바이더 미연결 빈 상태에서 설정 버튼을 렌더링하고 클릭 시 openSettingsToTab을 호출한다', () => {
		const openSettingsToTab = vi.fn();
		const props = createBaseProps({ hasProvider: false, openSettingsToTab });
		mounted = mount(ChatMessageList, { target: container, props });
		flushSync();

		expect(container.querySelector('.lumina-chat__empty')).not.toBeNull();
		const setupBtn = container.querySelector('.lumina-chat__setup-btn') as HTMLButtonElement | null;
		expect(setupBtn).not.toBeNull();
		setupBtn?.click();
		expect(openSettingsToTab).toHaveBeenCalledTimes(1);
	});

	it('프로바이더 연결 빈 상태에서 웰컴 안내와 전송 힌트를 렌더링한다', () => {
		const props = createBaseProps({ hasProvider: true, sendHint: 'Cmd+Enter로 전송' });
		mounted = mount(ChatMessageList, { target: container, props });
		flushSync();

		const empty = container.querySelector('.lumina-chat__empty');
		expect(empty).not.toBeNull();
		expect(empty?.textContent).toContain('Cmd+Enter로 전송');
		expect(container.querySelector('.lumina-chat__setup-btn')).toBeNull();
	});

	it('RAG 인덱싱 표시 활성화 시 loading-model 및 indexing 진행률 배너를 렌더링한다', () => {
		const loadingProps = createBaseProps({
			isRagEnabled: true,
			showIndexingIndicator: true,
			indexingState: {
				status: 'loading-model',
				totalFiles: 0,
				processedFiles: 0,
			},
		});
		mounted = mount(ChatMessageList, { target: container, props: loadingProps });
		flushSync();

		const loadingBanner = container.querySelector('.lumina-chat__rag-banner');
		expect(loadingBanner).not.toBeNull();
		void unmount(mounted);
		mounted = null;

		const indexingProps = createBaseProps({
			isRagEnabled: true,
			showIndexingIndicator: true,
			indexingState: {
				status: 'indexing',
				totalFiles: 100,
				processedFiles: 40,
			},
			indexingProgress: 40,
			estimatedTimeRemaining: 75,
		});
		mounted = mount(ChatMessageList, { target: container, props: indexingProps });
		flushSync();

		const indexingBanner = container.querySelector('.lumina-chat__rag-banner');
		expect(indexingBanner).not.toBeNull();
		expect(indexingBanner?.textContent).toContain('40');
		expect(indexingBanner?.textContent).toContain('100');
	});

	it('메시지가 존재하면 사용자/어시스턴트 Message를 렌더링하고 빈 상태를 숨긴다', () => {
		const messages: UIChatMessage[] = [
			{
				id: 'u1',
				role: 'user',
				content: '질문입니다',
				isStreaming: false,
				timestamp: Date.now(),
			},
			{
				id: 'a1',
				role: 'assistant',
				content: '답변입니다',
				isStreaming: false,
				timestamp: Date.now(),
			},
		];
		const props = createBaseProps({ messages });
		mounted = mount(ChatMessageList, { target: container, props });
		flushSync();

		expect(container.querySelector('.lumina-chat__empty')).toBeNull();
		expect(container.querySelectorAll('.lumina-message')).toHaveLength(2);
		expect(container.querySelector('.lumina-message--user')).not.toBeNull();
		expect(container.querySelector('.lumina-message--assistant')).not.toBeNull();
	});
});
