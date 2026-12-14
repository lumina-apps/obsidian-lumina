import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { t } from '../../../shared/locales/helpers';
import type {
	MocBacklinkTarget,
	SemanticLinkSuggestion,
} from '../../../shared/types/capture.types';
import CaptureLinkReviewPane from '../ui/CaptureLinkReviewPane.svelte';

describe('CaptureLinkReviewPane', () => {
	let container: HTMLDivElement | null = null;
	let instance: Record<string, unknown> | null = null;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		if (instance) {
			void unmount(instance);
			instance = null;
		}
		container?.remove();
		container = null;
		vi.restoreAllMocks();
	});

	function mountPane(props: {
		isPro: boolean;
		isStudioFull?: boolean;
		ragHintCount?: number;
		semanticSuggestions?: SemanticLinkSuggestion[];
		mocTargets?: MocBacklinkTarget[];
		onToggleSuggestion?: (path: string) => void;
		onAddMocNote?: () => void;
		onRemoveMocTarget?: (path: string) => void;
		onUpdateMocHeading?: (path: string, heading: string) => void;
		onOpenUpgrade?: () => void;
	}) {
		container = document.createElement('div');
		document.body.appendChild(container);
		instance = mount(CaptureLinkReviewPane, {
			target: container,
			props: {
				onToggleSuggestion: vi.fn(),
				onAddMocNote: vi.fn(),
				onRemoveMocTarget: vi.fn(),
				onUpdateMocHeading: vi.fn(),
				onOpenUpgrade: vi.fn(),
				...props,
			},
		});
		flushSync();
		return container;
	}

	it('Free 모드에서는 ragHintCount 유무에 따라 안내 문구를 다르게 표시하고 업그레이드 버튼과 Studio 클래스를 렌더링한다', () => {
		const onOpenUpgrade = vi.fn();
		const el = mountPane({
			isPro: false,
			isStudioFull: true,
			ragHintCount: 0,
			onOpenUpgrade,
		});

		const root = el.querySelector('.lumina-capture-link-review');
		expect(root?.classList.contains('is-studio-full')).toBe(true);
		expect(el.querySelector('.lumina-capture-link-review__locked-title')?.textContent?.trim()).toBe(
			t('sourceCapture.linkReview.proHeading'),
		);
		expect(el.querySelector('.lumina-capture-link-review__locked-desc')?.textContent?.trim()).toBe(
			t('sourceCapture.linkReview.proDesc'),
		);

		const upgradeBtn = el.querySelector('.lumina-capture-link-review__locked-box button.mod-cta') as HTMLButtonElement | null;
		expect(upgradeBtn).not.toBeNull();
		upgradeBtn?.click();
		expect(onOpenUpgrade).toHaveBeenCalledTimes(1);

		// ragHintCount > 0인 경우 힌트 개수 문구 노출
		void unmount(instance!);
		instance = null;
		el.remove();

		const elWithHint = mountPane({
			isPro: false,
			ragHintCount: 3,
			onOpenUpgrade,
		});
		expect(elWithHint.querySelector('.lumina-capture-link-review__locked-desc')?.textContent?.trim()).toBe(
			t('sourceCapture.review.ragHint', { count: 3 }),
		);
	});

	it('Pro 모드에서 시맨틱 추천이 비어 있으면 빈 상태 문구를 표시한다', () => {
		const el = mountPane({
			isPro: true,
			semanticSuggestions: [],
			mocTargets: [],
		});

		expect(el.querySelector('.lumina-capture-link-review__empty')?.textContent?.trim()).toBe(
			t('sourceCapture.linkReview.noSemanticMatches'),
		);
		expect(el.querySelectorAll('.lumina-capture-link-card')).toHaveLength(0);
	});

	it('Pro 모드에서 RAG/META 추천 카드와 스니펫을 렌더링하고 체크박스 토글 시 콜백을 호출한다', () => {
		const onToggleSuggestion = vi.fn();
		const suggestions: SemanticLinkSuggestion[] = [
			{
				path: 'Notes/Transformer.md',
				basename: 'Transformer',
				score: 0.874,
				snippet: 'Self-attention architecture overview.',
				selected: true,
				source: 'rag',
			},
			{
				path: 'Notes/Attention.md',
				basename: 'Attention',
				score: 0.6,
				snippet: '',
				selected: false,
				source: 'metadata',
			},
		];

		const el = mountPane({
			isPro: true,
			semanticSuggestions: suggestions,
			onToggleSuggestion,
		});

		const cards = Array.from(el.querySelectorAll('.lumina-capture-link-card'));
		expect(cards).toHaveLength(2);

		expect(cards[0]?.querySelector('.lumina-capture-link-card__title')?.textContent).toBe('[[Transformer]]');
		expect(cards[0]?.querySelector('.lumina-capture-link-card__badge')?.textContent?.trim()).toBe('RAG · 87%');
		expect(cards[0]?.querySelector('.lumina-capture-link-card__snippet')?.textContent).toBe(
			'Self-attention architecture overview.',
		);

		expect(cards[1]?.querySelector('.lumina-capture-link-card__title')?.textContent).toBe('[[Attention]]');
		expect(cards[1]?.querySelector('.lumina-capture-link-card__badge')?.textContent?.trim()).toBe('META · 60%');
		expect(cards[1]?.querySelector('.lumina-capture-link-card__snippet')).toBeNull();

		const checkboxes = Array.from(
			el.querySelectorAll('.lumina-capture-link-card input[type="checkbox"]'),
		) as HTMLInputElement[];
		expect(checkboxes[0]?.checked).toBe(true);
		expect(checkboxes[1]?.checked).toBe(false);

		checkboxes[1]?.dispatchEvent(new Event('change', { bubbles: true }));
		expect(onToggleSuggestion).toHaveBeenCalledTimes(1);
		expect(onToggleSuggestion).toHaveBeenCalledWith('Notes/Attention.md');
	});

	it('Pro 모드에서 MOC 역링크 대상 추가, 섹션 헤딩 입력, 삭제 버튼 인터랙션을 처리한다', () => {
		const onAddMocNote = vi.fn();
		const onUpdateMocHeading = vi.fn();
		const onRemoveMocTarget = vi.fn();
		const mocTargets: MocBacklinkTarget[] = [
			{
				path: 'MOC/AI Hub.md',
				basename: 'AI Hub',
				sectionHeading: 'Papers',
			},
			{
				path: 'MOC/Reading List.md',
				basename: 'Reading List',
				sectionHeading: '',
			},
		];

		const el = mountPane({
			isPro: true,
			mocTargets,
			onAddMocNote,
			onUpdateMocHeading,
			onRemoveMocTarget,
		});

		const addBtn = el.querySelector('.lumina-capture-link-review__header-row button.lumina-capture-btn-sm') as HTMLButtonElement | null;
		expect(addBtn).not.toBeNull();
		addBtn?.click();
		expect(onAddMocNote).toHaveBeenCalledTimes(1);

		const rows = Array.from(el.querySelectorAll('.lumina-capture-moc-row'));
		expect(rows).toHaveLength(2);
		expect(rows[0]?.querySelector('.lumina-capture-moc-row__name')?.textContent?.trim()).toBe('[[AI Hub]]');
		expect(rows[1]?.querySelector('.lumina-capture-moc-row__name')?.textContent?.trim()).toBe('[[Reading List]]');

		const sectionInput = rows[1]?.querySelector('.lumina-capture-moc-row__section') as HTMLInputElement;
		sectionInput.value = 'Related Captures';
		sectionInput.dispatchEvent(new Event('input', { bubbles: true }));
		expect(onUpdateMocHeading).toHaveBeenCalledTimes(1);
		expect(onUpdateMocHeading).toHaveBeenCalledWith('MOC/Reading List.md', 'Related Captures');

		const removeBtn = rows[0]?.querySelector('.lumina-capture-moc-row__remove') as HTMLButtonElement;
		removeBtn.click();
		expect(onRemoveMocTarget).toHaveBeenCalledTimes(1);
		expect(onRemoveMocTarget).toHaveBeenCalledWith('MOC/AI Hub.md');
	});
});
