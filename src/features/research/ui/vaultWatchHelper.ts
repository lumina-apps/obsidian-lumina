/**
 * vaultWatchHelper.ts
 *
 * 딥리서치 UI 컴포넌트에서 볼트 파일 변경 이벤트를 안전하게 구독·해제하는 공용 헬퍼입니다.
 */

import type { App, EventRef } from 'obsidian';

/** 구독 가능한 볼트 파일 이벤트 유형 */
export type VaultWatchEvent = 'create' | 'modify' | 'delete' | 'rename';

/**
 * 지정된 볼트 파일 이벤트들을 구독하고 cleanup 함수를 반환합니다.
 * 테스트·모바일 등 `vault.on`/`offref`가 없는 환경에서는 안전하게 no-op으로 동작합니다.
 */
export function subscribeVaultEvents(
	app: App | undefined,
	events: readonly VaultWatchEvent[],
	onChange: () => void,
): () => void {
	const vault = app?.vault;
	if (!vault || typeof vault.on !== 'function' || typeof vault.offref !== 'function') {
		return () => undefined;
	}

	const refs: EventRef[] = [];
	for (const event of events) {
		switch (event) {
			case 'create':
				refs.push(vault.on('create', onChange));
				break;
			case 'modify':
				refs.push(vault.on('modify', onChange));
				break;
			case 'delete':
				refs.push(vault.on('delete', onChange));
				break;
			case 'rename':
				refs.push(vault.on('rename', onChange));
				break;
		}
	}

	return () => {
		for (const ref of refs) {
			vault.offref(ref);
		}
	};
}
