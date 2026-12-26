import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type LuminaPlugin from '../../../main';
import * as llmProviders from '../../../core/llm-providers';
import { DEFAULT_SETTINGS } from '../../../core/settings/defaultSettings';
import type { ExtractedSourcePayload } from '../../../shared/types/capture.types';
import { CaptureAbortError } from '../extractors/sourceDetector';
import {
	CaptureNoLlmProviderError,
	generateCaptureBodyMarkdown,
} from '../services/captureBodyGenerator';
import * as mapReduceSummarizer from '../synthesis/mapReduceSummarizer';
import { getCaptureTemplateDefinition } from '../templates/captureTemplates';

function createMockPlugin(options?: {
	withProvider?: boolean;
	maxOutputTokens?: number;
}): LuminaPlugin {
	const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as LuminaPlugin['settings'];
	settings.connections.providers = options?.withProvider
		? [
				{
					id: 'prov-openai',
					type: 'openai',
					credential: 'sk-test',
					availableModels: ['gpt-4o-mini'],
					isVerified: true,
				},
			]
		: [];
	settings.sourceCapture = options?.withProvider
		? { llmProviderId: 'prov-openai', llmModelId: 'gpt-4o-mini' }
		: {};
	if (options?.maxOutputTokens !== undefined) {
		settings.chat.maxOutputTokens = options.maxOutputTokens;
	}
	return {
		app: {
			vault: {
				getMarkdownFiles: () => [],
				getAbstractFileByPath: () => null,
			},
			metadataCache: {
				getFileCache: () => null,
			},
		},
		settings,
	} as unknown as LuminaPlugin;
}

const SAMPLE_PAYLOADS: ExtractedSourcePayload[] = [
	{
		sourceId: 'src-1',
		type: 'web',
		title: 'Sample Article',
		sourceRef: 'https://example.com/post',
		text: 'Paragraph one.\n\nParagraph two.',
	},
];

describe('captureBodyGenerator', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('clipping 템플릿(usesLlm=false)은 프로바이더 없이 onClippingStart 호출 후 원문 클리핑 본문을 반환한다', async () => {
		const plugin = createMockPlugin({ withProvider: false });
		const createProviderSpy = vi.spyOn(llmProviders, 'createProvider');
		const onClippingStart = vi.fn();

		const result = await generateCaptureBodyMarkdown({
			app: plugin.app,
			plugin,
			templateId: 'clipping',
			templateDef: getCaptureTemplateDefinition('clipping'),
			isPro: false,
			payloads: SAMPLE_PAYLOADS,
			onClippingStart,
		});

		expect(onClippingStart).toHaveBeenCalledTimes(1);
		expect(createProviderSpy).not.toHaveBeenCalled();
		expect(result.usedLlm).toBe(false);
		expect(result.usedMapReduce).toBe(false);
		expect(result.bodyMarkdown).toContain('Paragraph one.');
	});

	it('LLM 프로바이더가 미설정된 경우 CaptureNoLlmProviderError를 던진다', async () => {
		const plugin = createMockPlugin({ withProvider: false });

		await expect(
			generateCaptureBodyMarkdown({
				app: plugin.app,
				plugin,
				templateId: 'summary',
				templateDef: getCaptureTemplateDefinition('summary'),
				isPro: true,
				payloads: SAMPLE_PAYLOADS,
				noLlmProviderErrorMessage: 'No LLM provider configured.',
			}),
		).rejects.toThrowError(
			new CaptureNoLlmProviderError('No LLM provider configured.'),
		);
	});

	it('enforceMinMapReduceTokens 옵션에 따라 Map-Reduce maxOutputTokens 하한 적용 여부가 분기된다', async () => {
		const plugin = createMockPlugin({ withProvider: true, maxOutputTokens: 1000 });
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);
		vi.spyOn(mapReduceSummarizer, 'shouldUseMapReduce').mockReturnValue(true);
		const mrSpy = vi
			.spyOn(mapReduceSummarizer, 'runMapReduceSynthesis')
			.mockResolvedValue({
				bodyMarkdown: '# MapReduce Body',
				totalChunks: 3,
				intermediateReduceCount: 0,
				omittedChunks: 0,
				hasTruncatedSource: false,
			});

		await generateCaptureBodyMarkdown({
			app: plugin.app,
			plugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: true,
			payloads: SAMPLE_PAYLOADS,
			enforceMinMapReduceTokens: false,
		});
		expect(mrSpy).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ maxOutputTokens: 1000 }),
		);

		await generateCaptureBodyMarkdown({
			app: plugin.app,
			plugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: true,
			payloads: SAMPLE_PAYLOADS,
			enforceMinMapReduceTokens: true,
		});
		expect(mrSpy).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({ maxOutputTokens: 8192 }),
		);
	});

	it('스트리밍 중 AbortSignal이 중단되면 onStreamStart/onStreamChunk 콜백 이후 CaptureAbortError를 던진다', async () => {
		const plugin = createMockPlugin({ withProvider: true });
		const ac = new AbortController();
		const onStreamStart = vi.fn();
		const onStreamChunk = vi.fn();

		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: vi.fn(
				async (
					_messages: unknown,
					_opts: unknown,
					onChunk: (chunk: string) => void,
				) => {
					onChunk('# Partial');
					ac.abort();
					onChunk(' ignored');
				},
			),
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		await expect(
			generateCaptureBodyMarkdown({
				app: plugin.app,
				plugin,
				templateId: 'summary',
				templateDef: getCaptureTemplateDefinition('summary'),
				isPro: false,
				payloads: SAMPLE_PAYLOADS,
				signal: ac.signal,
				onStreamStart,
				onStreamChunk,
			}),
		).rejects.toThrow(CaptureAbortError);

		expect(onStreamStart).toHaveBeenCalledWith('gpt-4o-mini');
		expect(onStreamChunk).toHaveBeenCalledTimes(1);
		expect(onStreamChunk).toHaveBeenCalledWith('# Partial');
	});

	it('단일 스트리밍 잘림 시 reasoning: off로 1회 재시도하고 추론 토큰 소진 빈 응답 시 예외를 발생시킨다', async () => {
		const plugin = createMockPlugin({ withProvider: true, maxOutputTokens: 2000 });
		const streamSpy = vi
			.fn()
			.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('<|channel>thought hidden<channel|># Half');
				return { finishReason: 'length' };
			})
			.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('&lt;think&gt;ok&lt;/think&gt;\n# Full Note');
				return { finishReason: 'stop' };
			});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: streamSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		const recovered = await generateCaptureBodyMarkdown({
			app: plugin.app,
			plugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: false,
			payloads: SAMPLE_PAYLOADS,
		});
		expect(streamSpy).toHaveBeenCalledTimes(2);
		expect(streamSpy.mock.calls[0][1].maxOutputTokens).toBe(8192);
		expect(streamSpy.mock.calls[1][1]).toMatchObject({ reasoning: { effort: 'off' } });
		expect(recovered.bodyMarkdown).toBe('# Full Note');
		expect(recovered.hasTruncatedSource).toBe(false);

		streamSpy.mockReset();
		streamSpy
			.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('<think>only reasoning');
				return { finishReason: 'MAX_TOKENS' };
			})
			.mockImplementationOnce(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
				onChunk('<|channel>thought still only reasoning');
				return { finishReason: 'MAX_TOKENS' };
			});

		await expect(
			generateCaptureBodyMarkdown({
				app: plugin.app,
				plugin,
				templateId: 'summary',
				templateDef: getCaptureTemplateDefinition('summary'),
				isPro: false,
				payloads: SAMPLE_PAYLOADS,
			}),
		).rejects.toThrow(/reasoning\/thinking tokens/i);
	});

	it('로컬 프로바이더(ollama)는 단일 스트리밍과 Map-Reduce 1차 호출에 reasoning: off를 적용하고 클라우드(openai)는 생략한다', async () => {
		const cloudPlugin = createMockPlugin({ withProvider: true });
		const cloudStreamSpy = vi.fn(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
			onChunk('# Cloud Note');
			return { finishReason: 'stop' };
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: cloudStreamSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		await generateCaptureBodyMarkdown({
			app: cloudPlugin.app,
			plugin: cloudPlugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: false,
			payloads: SAMPLE_PAYLOADS,
		});
		const cloudOpts = cloudStreamSpy.mock.calls[0][1] as { reasoning?: unknown };
		expect(cloudOpts.reasoning).toBeUndefined();

		const localPlugin = createMockPlugin({ withProvider: true });
		localPlugin.settings.connections.providers = [
			{
				id: 'prov-ollama',
				type: 'ollama',
				baseUrl: 'http://localhost:11434',
				credential: '',
				availableModels: ['qwen4:35b-a3b'],
				isVerified: true,
			},
		];
		localPlugin.settings.sourceCapture = {
			llmProviderId: 'prov-ollama',
			llmModelId: 'qwen4:35b-a3b',
		};
		const localStreamSpy = vi.fn(async (_m: unknown, _o: unknown, onChunk: (c: string) => void) => {
			onChunk('# Local Note');
			return { finishReason: 'stop' };
		});
		vi.spyOn(llmProviders, 'createProvider').mockReturnValue({
			stream: localStreamSpy,
		} as unknown as ReturnType<typeof llmProviders.createProvider>);

		await generateCaptureBodyMarkdown({
			app: localPlugin.app,
			plugin: localPlugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: false,
			payloads: SAMPLE_PAYLOADS,
		});
		const localOpts = localStreamSpy.mock.calls[0][1] as { reasoning?: unknown };
		expect(localOpts.reasoning).toEqual({ effort: 'off' });

		// Map-Reduce 경로에서도 로컬만 reduceReasoning: { effort: 'off' } 전달
		vi.spyOn(mapReduceSummarizer, 'shouldUseMapReduce').mockReturnValue(true);
		const mrSpy = vi.spyOn(mapReduceSummarizer, 'runMapReduceSynthesis').mockResolvedValue({
			bodyMarkdown: '# MR Body',
			totalChunks: 2,
			intermediateReduceCount: 0,
			omittedChunks: 0,
			hasTruncatedSource: false,
		});

		await generateCaptureBodyMarkdown({
			app: cloudPlugin.app,
			plugin: cloudPlugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: true,
			payloads: SAMPLE_PAYLOADS,
		});
		expect(mrSpy.mock.calls[0][0].reduceReasoning).toBeUndefined();

		await generateCaptureBodyMarkdown({
			app: localPlugin.app,
			plugin: localPlugin,
			templateId: 'summary',
			templateDef: getCaptureTemplateDefinition('summary'),
			isPro: true,
			payloads: SAMPLE_PAYLOADS,
		});
		expect(mrSpy.mock.calls[1][0].reduceReasoning).toEqual({ effort: 'off' });
	});
});
