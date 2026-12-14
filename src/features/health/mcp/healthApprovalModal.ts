import { Modal, type App } from 'obsidian';
import { t } from '../../../shared/locales/helpers';

/** 기본 승인 대기 타임아웃 (3분) */
const DEFAULT_APPROVAL_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_DISPLAYED_PATHS = 15;

/** 볼트 건강검진 원자적 치유 트랜잭션 승인 모달 요약 정보 */
export interface HealthHealingApprovalSummary {
	/** 작업 제목 */
	title: string;
	/** 작업 설명 */
	description: string;
	/** 변경·이동·삭제가 발생할 볼트 파일 경로 목록 */
	affectedPaths: readonly string[];
	/** 주의사항 목록 (휴지통 삭제, 유실된 서브패스 등) */
	warnings?: readonly string[];
	/** 파괴적 작업 여부 (true면 승인 버튼에 경고 스타일 적용) */
	destructive?: boolean;
}

/**
 * 외부 MCP 클라이언트 및 내장 에이전트 양쪽에서 ChatView 개폐 여부와 무관하게
 * 사용자에게 직접 치유 트랜잭션 변경 범위를 보여주고 승인을 요청하는 Obsidian 네이티브 모달.
 */
export class HealthMcpApprovalModal extends Modal {
	private readonly summary: HealthHealingApprovalSummary;
	private readonly signal?: AbortSignal;
	private readonly timeoutMs: number;
	private readonly onResolve: (approved: boolean) => void;
	private settled = false;
	private timeoutId: number | null = null;
	private abortListener: (() => void) | null = null;

	constructor(
		app: App,
		summary: HealthHealingApprovalSummary,
		onResolve: (approved: boolean) => void,
		opts?: { signal?: AbortSignal; timeoutMs?: number },
	) {
		super(app);
		this.summary = summary;
		this.onResolve = onResolve;
		this.signal = opts?.signal;
		this.timeoutMs = opts?.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
	}

	private settle(approved: boolean): void {
		if (this.settled) return;
		this.settled = true;

		if (this.timeoutId !== null) {
			window.clearTimeout(this.timeoutId);
			this.timeoutId = null;
		}
		if (this.signal && this.abortListener) {
			this.signal.removeEventListener('abort', this.abortListener);
			this.abortListener = null;
		}
		this.onResolve(approved);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty?.();
		this.modalEl?.classList?.add('lumina-health-mcp-approval-modal');

		if (this.signal?.aborted) {
			this.settle(false);
			this.close();
			return;
		}

		if (this.signal) {
			this.abortListener = () => {
				this.settle(false);
				this.close();
			};
			this.signal.addEventListener('abort', this.abortListener, { once: true });
		}

		if (this.timeoutMs > 0) {
			this.timeoutId = window.setTimeout(() => {
				this.settle(false);
				this.close();
			}, this.timeoutMs);
		}

		this.setTitle?.(t('mcpServerTools.healingApproval.title'));

		const headerEl = contentEl.createEl('h3', { text: this.summary.title });
		headerEl.style.marginTop = '0';

		contentEl.createEl('p', { text: this.summary.description });

		const warnings = this.summary.warnings?.filter((w) => w.trim().length > 0) ?? [];
		if (warnings.length > 0) {
			const warnBox = contentEl.createDiv({ cls: 'callout' });
			warnBox.style.padding = '8px 12px';
			warnBox.style.marginBottom = '12px';
			warnBox.style.borderLeft = '3px solid var(--text-warning)';
			warnBox.createEl('strong', { text: t('mcpServerTools.healingApproval.warningsTitle') });
			const warnList = warnBox.createEl('ul');
			warnList.style.margin = '4px 0 0';
			warnList.style.paddingLeft = '18px';
			for (const w of warnings) {
				warnList.createEl('li', { text: w });
			}
		}

		const uniquePaths = Array.from(new Set(this.summary.affectedPaths));
		contentEl.createEl('div', {
			text: t('mcpServerTools.healingApproval.affectedFiles', { count: uniquePaths.length }),
		});

		const listEl = contentEl.createEl('ul');
		listEl.style.maxHeight = '180px';
		listEl.style.overflowY = 'auto';
		listEl.style.margin = '6px 0 10px';
		listEl.style.paddingLeft = '18px';

		for (const filePath of uniquePaths.slice(0, MAX_DISPLAYED_PATHS)) {
			const li = listEl.createEl('li');
			li.createEl('code', { text: filePath });
		}
		if (uniquePaths.length > MAX_DISPLAYED_PATHS) {
			const rem = uniquePaths.length - MAX_DISPLAYED_PATHS;
			listEl.createEl('li', {
				text: t('mcpServerTools.healingApproval.moreFiles', { count: rem }),
			});
		}

		const hintEl = contentEl.createEl('p', {
			text: t('mcpServerTools.healingApproval.rollbackHint'),
		});
		hintEl.style.fontSize = '0.85em';
		hintEl.style.color = 'var(--text-muted)';

		const btnRow = contentEl.createDiv();
		btnRow.style.display = 'flex';
		btnRow.style.justifyContent = 'flex-end';
		btnRow.style.gap = '8px';
		btnRow.style.marginTop = '14px';

		const rejectBtn = btnRow.createEl('button', {
			text: t('mcpServerTools.healingApproval.reject'),
		});
		rejectBtn.addEventListener('click', () => {
			this.settle(false);
			this.close();
		});

		const approveBtn = btnRow.createEl('button', {
			text: t('mcpServerTools.healingApproval.approve'),
			cls: this.summary.destructive ? 'mod-warning' : 'mod-cta',
		});
		approveBtn.addEventListener('click', () => {
			this.settle(true);
			this.close();
		});
	}

	onClose(): void {
		this.settle(false);
		this.contentEl?.empty?.();
	}
}

/**
 * 볼트 건강검진 원자적 치유 트랜잭션 실행 전 네이티브 모달을 열어 사용자 승인을 받습니다.
 */
export function requestHealthHealingApproval(
	app: App,
	summary: HealthHealingApprovalSummary,
	opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<boolean> {
	if (opts?.signal?.aborted) {
		return Promise.resolve(false);
	}

	return new Promise<boolean>((resolve) => {
		const modal = new HealthMcpApprovalModal(app, summary, resolve, opts);
		modal.open();
	});
}
