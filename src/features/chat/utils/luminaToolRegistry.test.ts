import { describe, it, expect, afterEach } from 'vitest';
import { get } from 'svelte/store';
import {
	resetEntitlementState,
	setEntitlementState,
	setReleasedFeatures,
} from '../../../core/store/entitlementStore';
import { RESERVED_OPTIONAL_SLASH_IDS } from '../../../shared/utils/slashCommandId';
import {
	LUMINA_TOOL_DESCRIPTORS,
	accessibleLuminaTools,
	getMenuOrderedTools,
	getSlashOrderedTools,
} from './luminaToolRegistry';

describe('luminaToolRegistry', () => {
	afterEach(() => {
		resetEntitlementState();
	});

	it('모든 도구 slashId가 RESERVED_OPTIONAL_SLASH_IDS에 등록되어 있다', () => {
		const reserved = new Set<string>(RESERVED_OPTIONAL_SLASH_IDS);
		for (const tool of LUMINA_TOOL_DESCRIPTORS) {
			expect(reserved.has(tool.slashId)).toBe(true);
		}
	});

	it('메뉴 순서와 슬래시 명령어 순서가 기존 계약과 일치한다', () => {
		expect(getMenuOrderedTools(LUMINA_TOOL_DESCRIPTORS).map((t) => t.id)).toEqual([
			'daily-note',
			'deep-research',
			'source-capture',
			'voice-note',
			'batch-studio',
			'vault-health',
			'split-chat',
		]);

		expect(getSlashOrderedTools(LUMINA_TOOL_DESCRIPTORS).map((t) => t.slashId)).toEqual([
			'arena',
			'capture',
			'research',
			'daily',
			'voice',
			'batch',
			'health',
		]);
	});

	it('accessibleLuminaTools가 권한 변경에 반응해 도구를 필터링한다', () => {
		resetEntitlementState();
		setReleasedFeatures([]);
		expect(get(accessibleLuminaTools)).toHaveLength(0);

		setReleasedFeatures(['daily-note', 'source-capture']);
		expect(get(accessibleLuminaTools).map((t) => t.id)).toEqual([
			'daily-note',
			'source-capture',
		]);

		setEntitlementState({
			tier: 'pro',
			status: 'active',
			enabledFeatures: new Set(['split-chat', 'batch-studio']),
			releasedFeatures: new Set(['daily-note']),
		});
		expect(get(accessibleLuminaTools).map((t) => t.id)).toEqual([
			'daily-note',
			'batch-studio',
			'split-chat',
		]);
	});
});
