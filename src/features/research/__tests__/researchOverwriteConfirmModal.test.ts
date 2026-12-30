/** @vitest-environment jsdom */
import { describe, it, expect } from 'vitest';
import { App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import {
	ResearchOverwriteConfirmModal,
	confirmResearchOverwrite,
} from '../ui/ResearchOverwriteConfirmModal';

describe('ResearchOverwriteConfirmModal', () => {
	it('취소·덮어쓰기·사본 저장(CTA) 및 외부 닫기 결과를 정확히 반환한다', async () => {
		const app = new App();
		let modalInstance: ResearchOverwriteConfirmModal | null = null;
		const origOpen = ResearchOverwriteConfirmModal.prototype.open;
		ResearchOverwriteConfirmModal.prototype.open = function (this: ResearchOverwriteConfirmModal) {
			modalInstance = this;
			origOpen.call(this);
		};

		try {
			// 1. 취소 버튼
			const cancelPromise = confirmResearchOverwrite(app, 'Research/Note.md');
			const cancelButtons = Array.from(modalInstance!.contentEl.querySelectorAll('button'));
			expect(cancelButtons).toHaveLength(3);
			expect(cancelButtons[0].textContent).toBe(t('common.cancel'));
			cancelButtons[0].click();
			await expect(cancelPromise).resolves.toBe('cancel');

			// 2. 덮어쓰기 버튼
			const overwritePromise = confirmResearchOverwrite(app, 'Research/Note.md');
			const overwriteButtons = Array.from(modalInstance!.contentEl.querySelectorAll('button'));
			expect(overwriteButtons[1].textContent).toBe(t('deepResearch.save.overwriteConfirmBtn'));
			overwriteButtons[1].click();
			await expect(overwritePromise).resolves.toBe('overwrite');

			// 3. 사본 저장 버튼 (안전한 기본 CTA)
			const copyPromise = confirmResearchOverwrite(app, 'Research/Note.md');
			const copyButtons = Array.from(modalInstance!.contentEl.querySelectorAll('button'));
			expect(copyButtons[2].textContent).toBe(t('deepResearch.save.saveCopyBtn'));
			copyButtons[2].click();
			await expect(copyPromise).resolves.toBe('save-copy');

			// 4. Esc/외부 클릭으로 닫힘 → cancel
			const closePromise = confirmResearchOverwrite(app, 'Research/Note.md');
			modalInstance!.close();
			await expect(closePromise).resolves.toBe('cancel');
		} finally {
			ResearchOverwriteConfirmModal.prototype.open = origOpen;
		}
	});
});
