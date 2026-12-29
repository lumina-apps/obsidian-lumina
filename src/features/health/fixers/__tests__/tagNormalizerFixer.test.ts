import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TFile, type App } from 'obsidian';
import { getBatchState, resetBatchStore } from '../../../../core/store/batchStore';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../../core/store/entitlementStore';
import { restoreBatchSnapshots } from '../../../../core/vault/snapshotRollback';
import { t } from '../../../../shared/locales/helpers';
import {
	applyTagNormalization,
	HealthPreviewStaleError,
	previewTagNormalization,
	replaceTagsInMarkdown,
} from '../tagNormalizerFixer';

function makeFile(path: string): TFile {
	const name = path.split('/').pop() ?? path;
	return Object.assign(new TFile(), {
		path,
		name,
		basename: name.replace(/\.md$/i, ''),
		extension: 'md',
		stat: { ctime: 0, mtime: 0, size: 100 },
	});
}

describe('tagNormalizerFixer', () => {
	beforeEach(() => {
		resetBatchStore();
		resetEntitlementState();
		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['vault-health']),
		});
	});

	it('프론트매터와 본문 태그를 치환하되 코드블록과 인라인 코드는 보존하고 중복 태그를 제거한다', () => {
		const raw = [
			'---',
			'title: Test',
			'tags:',
			'  - AI',
			'  - ai',
			'  - other',
			'---',
			'',
			'본문에서 #AI 와 #AI/agent 를 사용합니다.',
			'인라인 `#AI` 는 바뀌면 안 됩니다.',
			'```md',
			'#AI',
			'```',
			'',
		].join('\n');

		const updated = replaceTagsInMarkdown(raw, ['AI', 'ai'], 'ai');
		expect(updated).toContain('  - ai\n  - other');
		expect(updated).not.toContain('  - AI');
		expect(updated).toContain('본문에서 #ai 와 #AI/agent 를 사용합니다.');
		expect(updated).toContain('인라인 `#AI` 는 바뀌면 안 됩니다.');
		expect(updated).toContain('```md\n#AI\n```');
	});

	it('하위 중첩 태그(#AI/agents)와 접미사 태그(#AI-v2)는 보존하고 단독 #AI만 치환한다', () => {
		const raw = [
			'---',
			'tags:',
			'  - AI',
			'  - AI/agents',
			'---',
			'',
			'단독 #AI 와 괄호 (#AI) 및 문장 끝 #AI.',
			'중첩 #AI/agents 와 하이픈 #AI-v2 와 언더스코어 #AI_extra 는 유지됩니다.',
		].join('\n');

		const updated = replaceTagsInMarkdown(raw, ['AI', 'ai'], 'ai');
		expect(updated).toContain('  - ai\n  - AI/agents');
		expect(updated).toContain('단독 #ai 와 괄호 (#ai) 및 문장 끝 #ai.');
		expect(updated).toContain(
			'중첩 #AI/agents 와 하이픈 #AI-v2 와 언더스코어 #AI_extra 는 유지됩니다.',
		);
	});

	it('마크다운 헤딩 앵커 링크·이미지·위키링크 앵커는 보존하고 괄호 안 일반 태그는 정규화한다', () => {
		const raw = [
			'[개요](#AI)와 [문서](note.md#AI)와 ![img](pic.png#AI)는 유지됩니다.',
			'위키링크 [[#AI]], [[#AI|개요]], [[note#AI]], ![[note#AI]]도 유지됩니다.',
			'하지만 괄호 (#AI) 및 일반 태그 #AI 와 [라벨](#AI) 옆 #AI 는 정규화됩니다.',
		].join('\n');

		const updated = replaceTagsInMarkdown(raw, ['AI', 'ai'], 'ai');
		expect(updated).toBe(
			[
				'[개요](#AI)와 [문서](note.md#AI)와 ![img](pic.png#AI)는 유지됩니다.',
				'위키링크 [[#AI]], [[#AI|개요]], [[note#AI]], ![[note#AI]]도 유지됩니다.',
				'하지만 괄호 (#ai) 및 일반 태그 #ai 와 [라벨](#AI) 옆 #ai 는 정규화됩니다.',
			].join('\n'),
		);
	});

	it('미리보기·일괄 적용 후 공용 히스토리에서 원클릭 롤백이 가능하다', async () => {
		const fileA = makeFile('Notes/a.md');
		const original = '---\ntags: [AI]\n---\nHello #AI\n';
		const contents: Record<string, string> = { 'Notes/a.md': original };

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === 'Notes/a.md' ? fileA : null),
				read: vi.fn(async (f: TFile) => contents[f.path] ?? ''),
				modify: vi.fn(async (f: TFile, next: string) => {
					contents[f.path] = next;
				}),
			},
		} as unknown as App;

		const previews = await previewTagNormalization(
			app,
			{
				canonicalKey: 'ai',
				recommendedTag: 'ai',
				totalOccurrences: 2,
				affectedFiles: ['Notes/a.md'],
				variants: [
					{ tag: 'AI', count: 2, files: ['Notes/a.md'] },
					{ tag: 'ai', count: 1, files: [] },
				],
			},
			'ai',
		);

		expect(previews).toHaveLength(1);
		const applied = await applyTagNormalization(app, previews, 'Normalize #ai');
		expect(applied.modifiedCount).toBe(1);
		expect(contents['Notes/a.md']).toBe('---\ntags: [ai]\n---\nHello #ai\n');

		const hist = getBatchState().history;
		expect(hist).toHaveLength(1);
		expect(hist[0].source).toBe('health');

		const restored = await restoreBatchSnapshots(app, hist[0].snapshots, new Set(), vi.fn());
		expect(restored).toBe(1);
		expect(contents['Notes/a.md']).toBe(original);
	});

	it('YAML 스칼라 다중 표기(쉼표·공백·따옴표 래핑)와 단수 tag: 키의 태그를 치환하고 중복을 제거한다', () => {
		const commaRaw = '---\ntags: AI, research, ai\n---\nBody\n';
		expect(replaceTagsInMarkdown(commaRaw, ['AI', 'ai'], 'ai')).toBe(
			'---\ntags: ai, research\n---\nBody\n',
		);

		const spaceRaw = '---\ntags: AI research\n---\nBody\n';
		expect(replaceTagsInMarkdown(spaceRaw, ['AI', 'ai'], 'ai')).toBe(
			'---\ntags: ai research\n---\nBody\n',
		);

		const quotedRaw = '---\ntags: "AI, ai, research"\n---\nBody\n';
		expect(replaceTagsInMarkdown(quotedRaw, ['AI', 'ai'], 'ai')).toBe(
			'---\ntags: "ai, research"\n---\nBody\n',
		);

		const singularRaw = '---\ntag: AI, other\n---\nBody\n';
		expect(replaceTagsInMarkdown(singularRaw, ['AI', 'ai'], 'ai')).toBe(
			'---\ntag: ai, other\n---\nBody\n',
		);
	});

	it('무료(Freemium) 및 비인증 상태에서는 미리보기만 허용되고 applyTagNormalization은 Pro 권한 예외로 차단된다', async () => {
		const fileA = makeFile('Notes/a.md');
		const original = '---\ntags: [AI]\n---\nHello #AI\n';
		const modifyMock = vi.fn();
		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === 'Notes/a.md' ? fileA : null),
				read: vi.fn(async () => original),
				modify: modifyMock,
			},
		} as unknown as App;

		// 1) Freemium 상태
		resetEntitlementState();
		setReleasedFeatures(['vault-health']);

		const previews = await previewTagNormalization(
			app,
			{
				canonicalKey: 'ai',
				recommendedTag: 'ai',
				totalOccurrences: 2,
				affectedFiles: ['Notes/a.md'],
				variants: [{ tag: 'AI', count: 2, files: ['Notes/a.md'] }],
			},
			'ai',
		);
		expect(previews).toHaveLength(1);
		await expect(applyTagNormalization(app, previews, 'Normalize #ai')).rejects.toThrow(
			t('vaultHealth.proLockedReason'),
		);

		// 2) 완전 비인증 상태
		setReleasedFeatures([]);
		await expect(applyTagNormalization(app, previews, 'Normalize #ai')).rejects.toThrow(
			t('vaultHealth.proLockedReason'),
		);
		expect(modifyMock).not.toHaveBeenCalled();
	});

	it('미리보기 이후 원문이 외부에서 수정되면 HealthPreviewStaleError로 중단하고 modify와 히스토리 저장을 수행하지 않는다', async () => {
		const fileA = makeFile('Notes/a.md');
		let currentContent = '---\ntags: [AI]\n---\nHello #AI\n';
		const modifyMock = vi.fn(async (_f: TFile, next: string) => {
			currentContent = next;
		});

		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => (p === 'Notes/a.md' ? fileA : null),
				read: vi.fn(async () => currentContent),
				modify: modifyMock,
			},
		} as unknown as App;

		const previews = await previewTagNormalization(
			app,
			{
				canonicalKey: 'ai',
				recommendedTag: 'ai',
				totalOccurrences: 2,
				affectedFiles: ['Notes/a.md'],
				variants: [
					{ tag: 'AI', count: 2, files: ['Notes/a.md'] },
					{ tag: 'ai', count: 1, files: [] },
				],
			},
			'ai',
		);
		expect(previews).toHaveLength(1);

		// 적용 전 외부 편집 발생
		currentContent = '---\ntags: [AI]\n---\nHello #AI (edited)\n';

		await expect(
			applyTagNormalization(app, previews, 'Normalize #ai'),
		).rejects.toBeInstanceOf(HealthPreviewStaleError);
		expect(modifyMock).not.toHaveBeenCalled();
		expect(getBatchState().history).toHaveLength(0);
		expect(currentContent).toBe('---\ntags: [AI]\n---\nHello #AI (edited)\n');
	});
});
