/**
 * vaultWatchHelper.ts
 *
 * UI 컴포넌트에서 볼트 파일 변경 이벤트를 안전하게 구독·해제하는 공용 헬퍼입니다.
 */

import type { App, EventRef } from 'obsidian';

/** 구독 가능한 볼트 파일 이벤트 유형 */
export type VaultWatchEvent = 'create' | 'modify' | 'delete' | 'rename';

/** 볼트 이벤트 구독 옵션 */
export interface VaultWatchOptions {
	/** 연속 이벤트 병합용 디바운스 시간(ms). 미지정 또는 0 이하이면 즉시 호출 */
	debounceMs?: number;
}

/**
 * 지정된 볼트 파일 이벤트들을 구독하고 cleanup 함수를 반환합니다.
 * 테스트·모바일 등 `vault.on`/`offref`가 없는 환경에서는 안전하게 no-op으로 동작합니다.
 */
export function subscribeVaultEvents(
	app: App | undefined,
	events: readonly VaultWatchEvent[],
	onChange: () => void,
	options?: VaultWatchOptions,
): () => void {
	const vault = app?.vault;
	if (!vault || typeof vault.on !== 'function' || typeof vault.offref !== 'function') {
		return () => undefined;
	}

	const debounceMs = options?.debounceMs ?? 0;
	let timer: number | null = null;
	const listener =
		debounceMs > 0
			? () => {
					if (timer !== null) {
						window.clearTimeout(timer);
					}
					timer = window.setTimeout(() => {
						timer = null;
						onChange();
					}, debounceMs);
				}
			: onChange;

	const refs: EventRef[] = [];
	const pushRef = (ref: EventRef | null | undefined) => {
		if (ref) {
			refs.push(ref);
		}
	};
	for (const event of events) {
		switch (event) {
			case 'create':
				pushRef(vault.on('create', listener));
				break;
			case 'modify':
				pushRef(vault.on('modify', listener));
				break;
			case 'delete':
				pushRef(vault.on('delete', listener));
				break;
			case 'rename':
				pushRef(vault.on('rename', listener));
				break;
		}
	}

	return () => {
		if (timer !== null) {
			window.clearTimeout(timer);
			timer = null;
		}
		for (const ref of refs) {
			vault.offref(ref);
		}
	};
}
