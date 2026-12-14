import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { App } from 'obsidian';
import { HealthMcpApprovalModal, requestHealthHealingApproval } from './healthApprovalModal';

describe('HealthMcpApprovalModal & requestHealthHealingApproval', () => {
	const mockApp = {} as unknown as App;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('resolves false immediately when AbortSignal is already aborted', async () => {
		const controller = new AbortController();
		controller.abort();

		const approved = await requestHealthHealingApproval(
			mockApp,
			{
				title: 'Test Action',
				description: 'Should not open',
				affectedPaths: ['Notes/A.md'],
			},
			{ signal: controller.signal },
		);
		expect(approved).toBe(false);
	});

	it('renders affected paths, warnings, and resolves true on Approve click', async () => {
		let capturedModal: HealthMcpApprovalModal | null = null;
		const origOpen = HealthMcpApprovalModal.prototype.open;
		vi.spyOn(HealthMcpApprovalModal.prototype, 'open').mockImplementation(function (
			this: HealthMcpApprovalModal,
		) {
			capturedModal = this;
			origOpen.call(this);
		});

		const promise = requestHealthHealingApproval(mockApp, {
			title: 'Merge Duplicates',
			description: 'Merge Note B into Note A',
			affectedPaths: Array.from({ length: 18 }, (_, i) => `Notes/Note-${i + 1}.md`),
			warnings: ['Note B will be trashed'],
			destructive: true,
		});

		expect(capturedModal).not.toBeNull();
		const contentEl = (capturedModal as unknown as HealthMcpApprovalModal).contentEl;
		expect(contentEl.textContent).toContain('Merge Duplicates');
		expect(contentEl.textContent).toContain('Note B will be trashed');
		expect(contentEl.textContent).toContain('Notes/Note-1.md');
		expect(contentEl.textContent).toContain('Notes/Note-15.md');
		expect(contentEl.textContent).not.toContain('Notes/Note-16.md');

		const approveBtn = contentEl.querySelector('button.mod-warning') as HTMLButtonElement | null;
		expect(approveBtn).not.toBeNull();
		approveBtn?.click();

		await expect(promise).resolves.toBe(true);
	});

	it('resolves false on Reject click, close, or abort while open', async () => {
		let capturedModal: HealthMcpApprovalModal | null = null;
		const origOpen = HealthMcpApprovalModal.prototype.open;
		vi.spyOn(HealthMcpApprovalModal.prototype, 'open').mockImplementation(function (
			this: HealthMcpApprovalModal,
		) {
			capturedModal = this;
			origOpen.call(this);
		});

		const rejectPromise = requestHealthHealingApproval(mockApp, {
			title: 'Tag Normalize',
			description: 'Normalize tags',
			affectedPaths: ['Notes/A.md'],
		});
		const rejectBtn = (capturedModal as unknown as HealthMcpApprovalModal).contentEl.querySelector(
			'button:not(.mod-cta):not(.mod-warning)',
		) as HTMLButtonElement | null;
		expect(rejectBtn).not.toBeNull();
		rejectBtn?.click();
		await expect(rejectPromise).resolves.toBe(false);

		const controller = new AbortController();
		const abortPromise = requestHealthHealingApproval(
			mockApp,
			{
				title: 'Broken Links',
				description: 'Fix links',
				affectedPaths: ['Notes/B.md'],
			},
			{ signal: controller.signal },
		);
		controller.abort();
		await expect(abortPromise).resolves.toBe(false);
	});
});
