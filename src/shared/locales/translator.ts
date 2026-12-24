import { App, Notice, Modal, normalizePath } from 'obsidian';
import type { LLMProviderConfig } from '../types/settings.types';
import type { ILLMProvider } from '../types/llm.types';
import type { ProjectConfig } from '../types/project.types';
import { ConfirmModal } from '../utils/modal';
import { addDynamicLocale, ensureEnLocaleLoaded, getEnLocale, removeDynamicLocale, setLanguage, t } from './helpers';
import { debugLogger } from '../debugLogger';
import { normalizeError } from '../utils/errorUtils';
import { findSupportedProvider, isProviderSupportedOnCurrentPlatform } from '../utils/modelUtils';

export interface TranslationDeps {
    providers: LLMProviderConfig[];
    activeProject?: Pick<ProjectConfig, 'defaultProviderId' | 'defaultModelId'>;
    createProvider: (config: LLMProviderConfig) => ILLMProvider;
}

/** LLM 번역 플로우 시작. 사용자 확인 후 번역 실행 */
export async function translatePluginLocales(app: App, deps: TranslationDeps): Promise<void> {
    let providerConfig: LLMProviderConfig | undefined;
    let modelName = '';

    const activeProject = deps.activeProject;
    if (activeProject?.defaultProviderId && activeProject?.defaultModelId) {
        providerConfig = findSupportedProvider(deps.providers, activeProject.defaultProviderId);
        if (providerConfig) {
            modelName = activeProject.defaultModelId;
        }
    }

    if (!providerConfig) {
        providerConfig = deps.providers.find(
            (p: LLMProviderConfig) => p.isVerified && p.availableModels.length > 0 && isProviderSupportedOnCurrentPlatform(p.type),
        );
        modelName = providerConfig?.availableModels[0] || '';
    }

    if (!providerConfig || !modelName) {
        new Notice(t('settings.translation.noValidModel'));
        return;
    }

    const providerAlias = providerConfig.type;

    return new Promise((resolve) => {
        const modal = new ConfirmModal(
            app,
            t('settings.translation.confirmTitle'),
            t('settings.translation.confirmMsg', { provider: providerAlias, model: modelName }),
            async () => {
                const progressModal = new Modal(app);
                progressModal.titleEl.setText(t('settings.translation.progressTitle'));
                progressModal.contentEl.createEl('div', {
                    text: t('settings.translation.progressMsg')
                });
                const isLocal = ['ollama', 'lmstudio', 'custom'].includes(providerConfig.type);
                const delayMsg = isLocal
                    ? t('settings.translation.delayLocal')
                    : t('settings.translation.delayCloud');

                progressModal.contentEl.createEl('div', {
                    text: delayMsg,
                    cls: 'setting-item-description',
                    attr: { style: 'margin-top: 10px;' }
                });
                progressModal.open();

                try {
                    await executeTranslation(app, deps.createProvider(providerConfig!), modelName);
                } catch (e) {
                    new Notice(`${t('settings.translation.fail')}${(e as Error).message}`);
                } finally {
                    progressModal.close();
                    resolve();
                }
            }
        );
        modal.open();
    });
}

/** LLM으로 번역 실행 후 캐시에 저장 */
async function executeTranslation(app: App, provider: ILLMProvider, model: string) {
    const systemLocale = window.navigator.language;

    await ensureEnLocaleLoaded();
    const sourceJson = JSON.stringify(getEnLocale(), null, 2);
    const prompt = `You are an expert software localization translator. Translate the following JSON object's values into the language: "${systemLocale}".
Maintain the exact JSON keys, structure, and formatting (including any placeholders like {{var}}).
Strictly output ONLY the raw valid JSON object. Do not include any conversational text, markdown code blocks (\` \` \`), or explanations.

Source JSON:
${sourceJson}
`;

    const reqStart = Date.now();
    const requestId = debugLogger.logRequest({
        provider: provider.providerId || 'translator',
        model,
        temperature: 0.1,
        maxTokens: 8192,
        stream: false,
        systemPrompt: `[Locale Translation — ${systemLocale}]`,
        messages: [{ role: 'user', content: prompt }],
    });

    let response: import('../types/llm.types').ChatResponse;
    try {
        response = await provider.chat([{ role: 'user', content: prompt }], {
            model,
            temperature: 0.1, // Low temp for more deterministic translation
        });
        debugLogger.logResponse(requestId, {
            model,
            content: response.content,
            durationMs: Date.now() - reqStart,
            usage: response.usage,
            ...(response.finishReason ? { stopReason: response.finishReason } : {}),
        });
    } catch (err) {
        debugLogger.logResponse(requestId, {
            model,
            content: `❌ [Error] ${err instanceof Error ? err.message : String(err)}`,
            durationMs: Date.now() - reqStart,
            stopReason: 'error',
        });
        throw err;
    }

    // Parse response
    let jsonStr = response.content.trim();
    if (jsonStr.startsWith('```json')) {
        jsonStr = jsonStr.substring(7);
        if (jsonStr.endsWith('```')) jsonStr = jsonStr.substring(0, jsonStr.length - 3);
    } else if (jsonStr.startsWith('```')) {
        jsonStr = jsonStr.substring(3);
        if (jsonStr.endsWith('```')) jsonStr = jsonStr.substring(0, jsonStr.length - 3);
    }

    let translatedData;
    try {
        translatedData = JSON.parse(jsonStr);
    } catch (e) {
        debugLogger.logError("translator", normalizeError(e, `Translation JSON Parse Error: ${e}`));
        debugLogger.logDebug("translator", `Raw Response: ${response}`);
        throw new Error("LLM이 올바른 JSON 형식을 반환하지 않았습니다.");
    }

    // Save to cache
    const configDir = app.vault.configDir;
    const cacheDir = normalizePath(`${configDir}/plugins/lumina/locales`);

    const exists = await app.vault.adapter.exists(cacheDir);
    if (!exists) {
        await app.vault.adapter.mkdir(cacheDir);
    }

    const cacheFile = normalizePath(`${cacheDir}/system.json`);
    await app.vault.adapter.write(cacheFile, JSON.stringify(translatedData, null, 2));

    // Load into memory
    addDynamicLocale('system', translatedData);
    await setLanguage('system');

    new Notice(t('settings.translation.success'));
}

/** 캐시된 번역을 디스크에서 메모리로 로드 */
export async function loadSystemLocaleCache(app: App): Promise<boolean> {
    const configDir = app.vault.configDir;
    const cacheFile = normalizePath(`${configDir}/plugins/lumina/locales/system.json`);

    if (await app.vault.adapter.exists(cacheFile)) {
        try {
            const data = await app.vault.adapter.read(cacheFile);
            const json = JSON.parse(data);
            addDynamicLocale('system', json);
            return true;
        } catch (e) {
            debugLogger.logError('translator', normalizeError(e, `Failed to load locale cache: ${e}`));
            return false;
        }
    }
    return false;
}

/** 캐시된 번역 삭제 */
export async function deleteSystemLocaleCache(app: App): Promise<boolean> {
    const configDir = app.vault.configDir;
    const cacheFile = normalizePath(`${configDir}/plugins/lumina/locales/system.json`);

    if (await app.vault.adapter.exists(cacheFile)) {
        try {
            await app.vault.adapter.remove(cacheFile);
            removeDynamicLocale('system');
            new Notice(t('settings.translation.cacheDeleted'));
            return true;
        } catch (e) {
            debugLogger.logError('translator', normalizeError(e, `Failed to delete locale cache: ${e}`));
            new Notice(`${t('settings.translation.cacheDeleteFail')}${normalizeError(e).message}`);
            return false;
        }
    }
    new Notice(t('settings.translation.noCache'));
    return false;
}