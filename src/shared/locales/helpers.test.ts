import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
	addDynamicLocale,
	setLanguage,
	getLanguage,
	t,
	getSystemLocale,
	getLangSuffix,
	getEnLocale,
	ensureEnLocaleLoaded,
	unflattenLocaleValues,
} from './helpers';

describe('Locale Helpers', () => {
	beforeEach(() => {
		// 기본 로케일 주입
		addDynamicLocale('en', {
			settings: {
				chat: {
					memoryMethod: "Memory Method",
				}
			},
			common: {
				noResults: "No results found.",
			},
			greeting: "Hello {{name}}"
		} as any);

		addDynamicLocale('ko', {
			settings: {
				chat: {
					memoryMethod: "메모리 방식",
				}
			},
			common: {
				noResults: "검색 결과가 없습니다.",
			},
			greeting: "안녕하세요 {{name}}"
		} as any);

		vi.stubGlobal('navigator', { language: 'ko-KR' });
	});

	afterEach(async () => {
		vi.unstubAllGlobals();
		addDynamicLocale('en', getEnLocale());
		await setLanguage('en');
	});

	describe('setLanguage & getLanguage', () => {
		it('언어를 설정하고 가져올 수 있다', async () => {
			await setLanguage('ko');
			expect(getLanguage()).toBe('ko');
		});

		it('지원되지 않는 언어는 en으로 폴백된다', async () => {
			// 테스트 환경에서는 localeLoaders가 동작하지 않아 catch 블록으로 빠지면서 en으로 fallback됨.
			await setLanguage('unknown_lang');
			expect(getLanguage()).toBe('en');
		});

		it('system 언어를 설정할 수 있다', async () => {
			await setLanguage('system');
			expect(getLanguage()).toBe('system');
		});
	});

	describe('t (번역)', () => {
		it('현재 언어의 번역을 반환한다', async () => {
			await setLanguage('ko');
			expect(t('settings.chat.memoryMethod' as any)).toBe('메모리 방식');
		});

		it('템플릿 변수를 치환한다', async () => {
			await setLanguage('en');
			expect(t('greeting' as any, { name: 'Alice' })).toBe('Hello Alice');
			
			await setLanguage('ko');
			expect(t('greeting' as any, { name: 'Alice' })).toBe('안녕하세요 Alice');
		});

		it('치환값에 $ 특수 패턴이 포함되어도 원형 그대로 치환한다', async () => {
			addDynamicLocale('en', {
				msg: 'Value: {{val}}',
			} as any);
			await setLanguage('en');

			expect(t('msg' as any, { val: '$& $` $\' $$ $100' })).toBe('Value: $& $` $\' $$ $100');
		});

		it('해당 키가 없으면 en으로 폴백한다', async () => {
			addDynamicLocale('ko', {
				settings: {}
			} as any);
			await setLanguage('ko');
			expect(t('settings.chat.memoryMethod' as any)).toBe('Memory Method');
		});

		it('en에도 키가 없으면 키 경로 자체를 반환한다', async () => {
			await setLanguage('en');
			expect(t('non.existent.key' as any)).toBe('non.existent.key');
		});

		it('system 언어일 때 fallback이 올바르게 동작한다', async () => {
			await setLanguage('system');
			// system 로케일 데이터가 로드되어 있지 않으므로 en으로 fallback되어야 함
			expect(t('settings.chat.memoryMethod' as any)).toBe('Memory Method');
		});

		it('common.noResults 키가 en 기본 로케일에서 정상 조회된다', async () => {
			await setLanguage('en');
			expect(t('common.noResults')).toBe('No results found.');
		});
	});

	describe('getSystemLocale', () => {
		it('navigator.language를 반환한다', () => {
			expect(getSystemLocale()).toBe('ko-KR');
		});

		it('navigator.language가 없으면 Unknown을 반환한다', () => {
			vi.stubGlobal('navigator', {});
			expect(getSystemLocale()).toBe('Unknown');
		});
	});

	describe('getLangSuffix', () => {
		it('system이 아닐 때 언어 코드를 대문자로 반환한다', () => {
			expect(getLangSuffix('ko')).toBe('KO');
			expect(getLangSuffix('zh-tw')).toBe('ZH_TW');
		});

		it('system일 때 navigator 언어에 맞춰 반환한다', () => {
			vi.stubGlobal('navigator', { language: 'ko-KR' });
			expect(getLangSuffix('system')).toBe('KO');

			vi.stubGlobal('navigator', { language: 'zh-tw' });
			expect(getLangSuffix('system')).toBe('ZH_TW');

			vi.stubGlobal('navigator', { language: 'zh-CN' });
			expect(getLangSuffix('system')).toBe('ZH');
		});
	});

	describe('unflattenLocaleValues & ensureEnLocaleLoaded', () => {
		it('en 트리 구조 순서대로 값 배열을 중첩 객체로 복원하고 null 항목은 생략해 en 폴백을 유지한다', async () => {
			const enTemplate = {
				common: { ok: 'OK', cancel: 'Cancel' },
				settings: { title: 'Settings', nested: { label: 'Label' } },
			};
			const restored = unflattenLocaleValues(enTemplate, ['확인', null, '설정', '라벨']);
			expect(restored).toEqual({
				common: { ok: '확인' },
				settings: { title: '설정', nested: { label: '라벨' } },
			});

			addDynamicLocale('en', enTemplate as any);
			addDynamicLocale('ko', restored);
			await setLanguage('ko');
			expect(t('common.ok' as any)).toBe('확인');
			expect(t('common.cancel' as any)).toBe('Cancel');
			expect(t('settings.nested.label' as any)).toBe('라벨');
		});

		it('하위 키가 모두 null인 중첩 객체는 불필요하게 생성하지 않는다', () => {
			const enTemplate = {
				a: { x: 'X', y: 'Y' },
				b: 'B',
			};
			const restored = unflattenLocaleValues(enTemplate, [null, null, '비']);
			expect(restored).toEqual({ b: '비' });
		});

		it('ensureEnLocaleLoaded는 미압축(Vitest) 환경에서 에러 없이 즉시 완료되고 getEnLocale을 유지한다', async () => {
			await expect(ensureEnLocaleLoaded()).resolves.toBeUndefined();
			expect(Object.keys(getEnLocale()).length).toBeGreaterThan(0);
		});
	});

	describe('로케일 키 정합성', () => {
		const LOCALE_CODES = ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt', 'ru', 'zh', 'zh-tw'];
		// 템플릿 문법 설명용 중괄호 리터럴 예시는 보간 플레이스홀더 비교에서 제외
		const LITERAL_BRACE_KEYS = new Set(['sourceCapture.templates.customDesc']);

		function flattenEntries(obj: Record<string, unknown>, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
			for (const [k, v] of Object.entries(obj)) {
				const fullKey = prefix ? `${prefix}.${k}` : k;
				if (v && typeof v === 'object' && !Array.isArray(v)) {
					flattenEntries(v as Record<string, unknown>, fullKey, out);
				} else {
					out[fullKey] = v;
				}
			}
			return out;
		}

		function extractPlaceholders(value: unknown): string[] {
			if (typeof value !== 'string') return [];
			const matches = value.match(/\{\{[^}]+\}\}/g) ?? [];
			return [...new Set(matches)].sort();
		}

		it('모든 11개 로케일 JSON 파일이 en.json의 모든 키를 포함한다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const enJson = JSON.parse(fs.readFileSync(path.join(localesDir, 'en.json'), 'utf8')) as Record<string, unknown>;
			const enKeys = Object.keys(flattenEntries(enJson));

			for (const code of LOCALE_CODES) {
				const data = JSON.parse(fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8')) as Record<string, unknown>;
				const keySet = new Set(Object.keys(flattenEntries(data)));
				const missing = enKeys.filter(k => !keySet.has(k));
				expect(missing, `${code}.json 누락 키`).toEqual([]);
			}
		});

		it('모든 11개 로케일 JSON 파일에 en.json에 없는 잉여 키가 없다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const enJson = JSON.parse(fs.readFileSync(path.join(localesDir, 'en.json'), 'utf8')) as Record<string, unknown>;
			const enKeySet = new Set(Object.keys(flattenEntries(enJson)));

			for (const code of LOCALE_CODES) {
				const data = JSON.parse(fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8')) as Record<string, unknown>;
				const extra = Object.keys(flattenEntries(data)).filter(k => !enKeySet.has(k));
				expect(extra, `${code}.json 잉여 키`).toEqual([]);
			}
		});

		it('모든 11개 로케일 JSON 파일의 보간 플레이스홀더({{...}})가 en.json과 일치한다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const enJson = JSON.parse(fs.readFileSync(path.join(localesDir, 'en.json'), 'utf8')) as Record<string, unknown>;
			const enFlat = flattenEntries(enJson);

			for (const code of LOCALE_CODES) {
				const data = JSON.parse(fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8')) as Record<string, unknown>;
				const locFlat = flattenEntries(data);
				const diffs: Array<{ key: string; en: string[]; actual: string[] }> = [];

				for (const [key, enVal] of Object.entries(enFlat)) {
					if (LITERAL_BRACE_KEYS.has(key)) continue;
					const enPh = extractPlaceholders(enVal);
					const locPh = extractPlaceholders(locFlat[key]);
					if (JSON.stringify(enPh) !== JSON.stringify(locPh)) {
						diffs.push({ key, en: enPh, actual: locPh });
					}
				}

				expect(diffs, `${code}.json 플레이스홀더 불일치`).toEqual([]);
			}
		});

		it('모든 11개 로케일 JSON 파일에 단일 중괄호 플레이스홀더({var})가 남아 있지 않다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			// interpolate()는 {{key}}만 치환하므로 단일 중괄호 {key}는 화면에 그대로 노출됨
			const singleBracePattern = /(?<!\{)\{[a-zA-Z0-9_]+\}(?!\})/g;

			for (const code of LOCALE_CODES) {
				const data = JSON.parse(fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8')) as Record<string, unknown>;
				const locFlat = flattenEntries(data);
				const invalid: Array<{ key: string; matches: string[] }> = [];

				for (const [key, val] of Object.entries(locFlat)) {
					if (LITERAL_BRACE_KEYS.has(key) || typeof val !== 'string') continue;
					const matches = val.match(singleBracePattern);
					if (matches && matches.length > 0) {
						invalid.push({ key, matches });
					}
				}

				expect(invalid, `${code}.json 단일 중괄호 플레이스홀더 발견`).toEqual([]);
			}
		});

		it('en.json과 locale.types.ts의 Translation 타입 키가 양방향으로 일치한다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const ts = await import('typescript');
			const localesDir = path.resolve(__dirname);

			const enJson = JSON.parse(fs.readFileSync(path.join(localesDir, 'en.json'), 'utf8')) as Record<string, unknown>;
			const enKeys = Object.keys(flattenEntries(enJson));

			const typeSrc = fs.readFileSync(path.join(localesDir, 'locale.types.ts'), 'utf8');
			const sf = ts.createSourceFile('locale.types.ts', typeSrc, ts.ScriptTarget.Latest, true);
			const ifaceMap = new Map<string, import('typescript').InterfaceDeclaration>();
			sf.forEachChild(node => {
				if (ts.isInterfaceDeclaration(node)) {
					ifaceMap.set(node.name.text, node);
				}
			});

			// 중첩 객체 리터럴, 동일 파일 인터페이스 참조, Partial/Required/Readonly 래퍼를 재귀적으로 풀어 리프 키 추출
			const unwrapTypeNode = (typeNode: import('typescript').TypeNode | undefined, prefix: string, out: string[]): void => {
				if (!typeNode) {
					out.push(prefix);
					return;
				}
				if (ts.isParenthesizedTypeNode(typeNode)) {
					unwrapTypeNode(typeNode.type, prefix, out);
					return;
				}
				if (ts.isTypeLiteralNode(typeNode)) {
					collectMembers(typeNode.members, prefix, out);
					return;
				}
				if (ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
					const refName = typeNode.typeName.text;
					if ((refName === 'Partial' || refName === 'Required' || refName === 'Readonly') && typeNode.typeArguments?.length === 1) {
						unwrapTypeNode(typeNode.typeArguments[0], prefix, out);
						return;
					}
					const targetIface = ifaceMap.get(refName);
					if (targetIface) {
						collectMembers(targetIface.members, prefix, out);
						return;
					}
				}
				out.push(prefix);
			};

			const collectMembers = (members: import('typescript').NodeArray<import('typescript').TypeElement>, prefix: string, out: string[]): void => {
				for (const member of members) {
					if (!ts.isPropertySignature(member) || !member.name) continue;
					const propName = ts.isIdentifier(member.name)
						? member.name.text
						: ts.isStringLiteral(member.name)
							? member.name.text
							: member.name.getText(sf);
					const fullKey = prefix ? `${prefix}.${propName}` : propName;
					unwrapTypeNode(member.type, fullKey, out);
				}
			};

			const translationIface = ifaceMap.get('Translation');
			expect(translationIface, 'Translation 인터페이스가 존재해야 함').toBeDefined();
			const typeKeys: string[] = [];
			if (translationIface) {
				collectMembers(translationIface.members, '', typeKeys);
			}

			const enKeySet = new Set(enKeys);
			const typeKeySet = new Set(typeKeys);
			const missingInTypes = enKeys.filter(k => !typeKeySet.has(k));
			const missingInEn = typeKeys.filter(k => !enKeySet.has(k));

			expect(missingInTypes, 'locale.types.ts에 누락된 en.json 키').toEqual([]);
			expect(missingInEn, 'en.json에 누락된 locale.types.ts 키').toEqual([]);
		});

		it('복구된 uiMessages 및 summarization 키가 키 문자열이 아닌 번역 텍스트를 반환한다', async () => {
			addDynamicLocale('en', getEnLocale());
			await setLanguage('en');

			expect(t('uiMessages.errorLoadingSettings')).toBe('Failed to load settings tab.');
			expect(t('uiMessages.actionApproval.mcpTool', { name: 'search' })).toBe('MCP Tool: search');
			expect(t('uiMessages.actionApproval.mcpToolDesc')).not.toBe('uiMessages.actionApproval.mcpToolDesc');
			expect(t('summarization.prompt.intro')).not.toBe('summarization.prompt.intro');
			expect(t('summarization.prompt.roleUser')).toBe('User');
			expect(t('summarization.prompt.roleAI')).toBe('AI');
		});

		it('Lumina Tools 메뉴의 6개 도구 타이틀 키가 en/ko 로케일에서 키 문자열로 노출되지 않는다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const toolTitleKeys = [
				'sourceCapture.title',
				'splitChat.title',
				'voiceNote.title',
				'batchStudio.title',
				'vaultHealth.title',
				'deepResearch.title',
			] as const;

			for (const code of ['en', 'ko'] as const) {
				const data = JSON.parse(
					fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8'),
				) as Record<string, unknown>;
				addDynamicLocale(code, data);
				await setLanguage(code);

				for (const key of toolTitleKeys) {
					const translated = t(key);
					expect(translated, `${code}: ${key}`).not.toBe(key);
					expect(translated.trim().length, `${code}: ${key}`).toBeGreaterThan(0);
				}
			}
		});

		it('common 네임스페이스의 모든 26개 키가 en/ko 로케일에서 실제 번역 문자열을 반환한다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const commonKeys = [
				'common.save',
				'common.cancel',
				'common.close',
				'common.delete',
				'common.remove',
				'common.add',
				'common.copy',
				'common.error',
				'common.back',
				'common.settings',
				'common.loading',
				'common.refresh',
				'common.noResults',
				'common.undo',
				'common.reject',
				'common.preview',
				'common.clearSearch',
				'common.openNote',
				'common.openFile',
				'common.pause',
				'common.resume',
				'common.done',
				'common.rescan',
				'common.upgradeToPro',
				'common.history',
				'common.generating',
			] as const;

			expect(commonKeys).toHaveLength(26);

			for (const code of ['en', 'ko'] as const) {
				const data = JSON.parse(
					fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8'),
				) as Record<string, unknown>;
				addDynamicLocale(code, data);
				await setLanguage(code);

				for (const key of commonKeys) {
					const translated = t(key);
					expect(translated, `${code}: ${key}`).not.toBe(key);
					expect(translated.trim().length, `${code}: ${key}`).toBeGreaterThan(0);
				}
			}
		});

		it('11개 로케일 전체에 이중 이스케이프(\\n), guide 끝 공백, singleLineTitle 개행 문제가 없다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const files = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json')).sort();
			expect(files).toHaveLength(11);

			const checkNoLiteralNewlineEscape = (obj: Record<string, unknown>, file: string, prefix = '') => {
				for (const [k, v] of Object.entries(obj)) {
					const keyPath = prefix ? `${prefix}.${k}` : k;
					if (typeof v === 'string') {
						expect(v.includes('\\n'), `${file}: ${keyPath}`).toBe(false);
					} else if (v && typeof v === 'object' && !Array.isArray(v)) {
						checkNoLiteralNewlineEscape(v as Record<string, unknown>, file, keyPath);
					}
				}
			};

			for (const file of files) {
				const data = JSON.parse(
					fs.readFileSync(path.join(localesDir, file), 'utf8'),
				) as Record<string, unknown>;
				checkNoLiteralNewlineEscape(data, file);

				const settings = data.settings as Record<string, Record<string, unknown>>;
				const connections = settings.connections;
				const mcp = settings.mcp;
				const localServer = mcp.localServer as Record<string, unknown>;

				expect(typeof localServer.guide, `${file}: guide`).toBe('string');
				expect((localServer.guide as string).trimEnd(), `${file}: guide trailing space`).toBe(localServer.guide);

				for (const [section, value] of [
					['settings.connections.singleLineTitle', connections.singleLineTitle],
					['settings.mcp.singleLineTitle', mcp.singleLineTitle],
				] as const) {
					expect(typeof value, `${file}: ${section}`).toBe('string');
					expect((value as string).trim().length, `${file}: ${section} empty`).toBeGreaterThan(0);
					expect((value as string).includes('\n'), `${file}: ${section} newline`).toBe(false);
				}
			}
		});

		it('비영어 10개 로케일에서 Voice Studio 및 Voice-to-Note 기능 타이틀이 영문 원문으로 남지 않는다', async () => {
			const fs = await import('fs');
			const path = await import('path');
			const localesDir = path.resolve(__dirname);
			const nonEnglishLocales = ['de', 'es', 'fr', 'it', 'ja', 'ko', 'pt', 'ru', 'zh', 'zh-tw'] as const;

			for (const code of nonEnglishLocales) {
				const data = JSON.parse(
					fs.readFileSync(path.join(localesDir, `${code}.json`), 'utf8'),
				) as Record<string, unknown>;
				addDynamicLocale(code, data);
				await setLanguage(code);

				expect(t('voiceNote.studioTitle'), `${code}: voiceNote.studioTitle`).not.toContain('Voice Studio');
				expect(t('voiceNote.cmdOpenStudio'), `${code}: voiceNote.cmdOpenStudio`).not.toContain('Voice Studio');
				expect(t('voiceNote.studio.openStudioTooltip'), `${code}: voiceNote.studio.openStudioTooltip`).not.toContain('Voice Studio');
				expect(t('voiceNote.cmdToggleRecord'), `${code}: voiceNote.cmdToggleRecord`).not.toContain('Voice-to-Note');
				expect(t('voiceNote.recorder.title'), `${code}: voiceNote.recorder.title`).not.toContain('Voice-to-Note');
				expect(t('voiceNote.notices.transcribeFailed'), `${code}: voiceNote.notices.transcribeFailed`).not.toContain('Voice-to-Note');
			}

			// 한국어 기능 타이틀 통일 검증 (영문 괄호 병기 제거 및 스튜디오 탭 통일)
			const koData = JSON.parse(
				fs.readFileSync(path.join(localesDir, 'ko.json'), 'utf8'),
			) as Record<string, unknown>;
			addDynamicLocale('ko', koData);
			await setLanguage('ko');

			expect(t('voiceNote.studioTitle')).toBe('보이스 스튜디오');
			expect(t('voiceNote.title')).toBe('음성 노트');
			expect(t('sourceCapture.title')).toBe('소스 노트화');
			expect(t('sourceCapture.settings.heading')).toBe('소스 노트화');
		});
	});
});
