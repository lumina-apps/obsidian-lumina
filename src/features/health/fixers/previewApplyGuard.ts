/**
 * previewApplyGuard.ts
 *
 * 미리보기 생성 시점의 원문(`beforeContent`)과 적용 시점의 최신 원문을 대조해
 * 검수 중 외부에서 수정된 노트가 덮어쓰이는 것을 방지하는 Stale Check 공용 헬퍼입니다.
 */

import { App, TFile } from 'obsidian';
import { t } from '../../../shared/locales/helpers';
import type { BatchSnapshotEntry } from '../../../shared/types/batch.types';

/** Stale Check가 가능한 단일 파일 미리보기 변경 단위 */
export interface PreviewFileChange {
	path: string;
	beforeContent: string;
	afterContent: string;
}

function formatStalePathsSummary(stalePaths: readonly string[]): string {
	if (stalePaths.length <= 3) {
		return stalePaths.join(', ');
	}
	return `${stalePaths.slice(0, 3).join(', ')} (+${stalePaths.length - 3})`;
}

/**
 * 미리보기 이후 외부에서 파일이 수정되어 적용을 안전하게 중단했을 때 던지는 오류입니다.
 */
export class HealthPreviewStaleError extends Error {
	readonly stalePaths: string[];

	constructor(stalePaths: readonly string[]) {
		const pathsSummary = formatStalePathsSummary(stalePaths);
		super(t('vaultHealth.previewStaleConflictError', { paths: pathsSummary }));
		this.name = 'HealthPreviewStaleError';
		this.stalePaths = [...stalePaths];
	}
}

/**
 * 미리보기 목록을 적용하기 전·중간에 Stale Check를 수행해 안전하게 볼트에 반영합니다.
 * 1) 사전 검사: 모든 대상 파일을 읽어 하나라도 변경됐으면 아무 파일도 쓰지 않고 즉시 중단합니다.
 * 2) 실제 쓰기: `vault.process`(미지원 테스트 목에서는 `read`+`modify` 폴백) 내부에서
 *    한 번 더 원문을 대조해 쓰기 직전 경합까지 차단합니다.
 */
export async function writePreviewsWithStaleCheck(
	app: App,
	previews: readonly PreviewFileChange[],
): Promise<{ snapshots: BatchSnapshotEntry[]; stalePaths: string[] }> {
	const stalePaths: string[] = [];
	const readyOps: Array<{ file: TFile; preview: PreviewFileChange }> = [];

	// 1단계 사전 검사: 쓰기 전 모든 대상 파일의 원문 일치 여부 확인
	for (const preview of previews) {
		const file = app.vault.getAbstractFileByPath(preview.path);
		if (!(file instanceof TFile)) continue;

		const currentRaw = await app.vault.read(file);
		if (currentRaw === preview.afterContent) {
			continue;
		}
		if (currentRaw !== preview.beforeContent) {
			stalePaths.push(file.path);
			continue;
		}
		readyOps.push({ file, preview });
	}

	if (stalePaths.length > 0) {
		return { snapshots: [], stalePaths };
	}

	// 2단계 실제 쓰기: vault.process(또는 폴백)로 원자적 재검증 후 반영
	const snapshots: BatchSnapshotEntry[] = [];
	const writeStalePaths: string[] = [];
	const hasProcess = typeof app.vault.process === 'function';

	for (const op of readyOps) {
		if (hasProcess) {
			let capturedRaw = '';
			let changed = false;
			let staleDuringWrite = false;

			await app.vault.process(op.file, (latestRaw) => {
				if (latestRaw === op.preview.afterContent) {
					return latestRaw;
				}
				if (latestRaw !== op.preview.beforeContent) {
					staleDuringWrite = true;
					return latestRaw;
				}
				capturedRaw = latestRaw;
				changed = true;
				return op.preview.afterContent;
			});

			if (staleDuringWrite) {
				writeStalePaths.push(op.file.path);
				break;
			}
			if (changed) {
				snapshots.push({
					path: op.file.path,
					originalRawContent: capturedRaw,
				});
			}
		} else {
			const latestRaw = await app.vault.read(op.file);
			if (latestRaw === op.preview.afterContent) {
				continue;
			}
			if (latestRaw !== op.preview.beforeContent) {
				writeStalePaths.push(op.file.path);
				break;
			}
			await app.vault.modify(op.file, op.preview.afterContent);
			snapshots.push({
				path: op.file.path,
				originalRawContent: latestRaw,
			});
		}
	}

	return { snapshots, stalePaths: writeStalePaths };
}
