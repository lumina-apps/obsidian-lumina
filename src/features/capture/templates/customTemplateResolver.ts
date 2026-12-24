/**
 * customTemplateResolver.ts
 *
 * 볼트 커스텀 마크다운(`.md`) 템플릿 해석기 파사드 모듈.
 * 세부 구현은 변수 치환(`customTemplateVars.ts`), YAML 프론트매터(`customTemplateYaml.ts`),
 * LLM 프롬프트/슬롯(`customTemplatePrompt.ts`), 볼트 파일 IO(`customTemplateFiles.ts`)로 분리되어 있습니다.
 */

import type { App } from 'obsidian';
import { loadVaultTemplateContent as loadVaultTemplateContentImpl } from './customTemplateFiles';

export {
	type CustomTemplateVars,
	type CustomTemplateVariableSpec,
	CUSTOM_TEMPLATE_VARIABLE_SPECS,
	LUMINA_LINKS_START_MARKER,
	LUMINA_LINKS_END_MARKER,
	applyConditionalTemplateBlocks,
	renderCustomTemplateVariables,
} from './customTemplateVars';

export {
	extractCustomTemplateFrontmatter,
	mergeCaptureFrontmatter,
	extractCustomTemplateOverrides,
} from './customTemplateYaml';

export {
	prepareCustomTemplateForLlm,
	injectCustomContentPlaceholder,
	injectCustomLinksPlaceholder,
	buildCustomTemplatePromptInstruction,
	buildTemplateVarsFromPayloads,
} from './customTemplatePrompt';

export {
	type VaultTemplateValidationResult,
	validateVaultTemplatePath,
	buildStarterCustomTemplateMarkdown,
	resolveStarterCustomTemplatePath,
	createStarterCustomTemplateFile,
	listCustomTemplatesInFolder,
} from './customTemplateFiles';

/**
 * 볼트 내 커스텀 템플릿 `.md` 파일의 본문을 읽어옵니다 (존재하지 않으면 null).
 * 테스트의 `vi.spyOn(customTemplateResolver, 'loadVaultTemplateContent')` 호환을 위해 래퍼로 유지합니다.
 */
export async function loadVaultTemplateContent(
	app: App,
	templatePath: string,
): Promise<string | null> {
	return await loadVaultTemplateContentImpl(app, templatePath);
}
