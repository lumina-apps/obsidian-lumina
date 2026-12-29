/**
 * useActiveSkills.svelte.ts
 *
 * 채팅 입력창에서 Agent Skills 활성 목록 로드·구독 및 선택/해제 로직을 캡슐화하는
 * Svelte 5 Runes composable.
 */

import type LuminaPlugin from "../../../../main";
import type { SkillMetadata } from "../../../../shared/types/skill.types";

/** useActiveSkills 의존성 getter */
export interface UseActiveSkillsDeps {
	getPlugin: () => LuminaPlugin;
	getSkillsEnabled: () => boolean;
	getSelectedSkills: () => SkillMetadata[];
	setSelectedSkills: (next: SkillMetadata[]) => void;
}

/**
 * 활성 Agent Skills 목록 동기화 및 선택 헬퍼.
 */
export function useActiveSkills(deps: UseActiveSkillsDeps) {
	let availableSkills = $state<SkillMetadata[]>([]);

	$effect(() => {
		const enabled = deps.getSkillsEnabled();
		if (!enabled) {
			availableSkills = [];
			if (deps.getSelectedSkills().length > 0) {
				deps.setSelectedSkills([]);
			}
			return;
		}

		let cancelled = false;
		let unsubscribe: (() => void) | undefined;

		const syncSkills = async () => {
			const manager = await deps.getPlugin().ensureSkillManager();
			if (cancelled || !manager) {
				if (!cancelled) availableSkills = [];
				return;
			}
			const refreshList = async () => {
				const list = await manager.getActiveSkills();
				if (!cancelled) {
					availableSkills = list;
				}
			};
			await refreshList();
			if (!cancelled) {
				unsubscribe = manager.subscribe(() => {
					void refreshList();
				});
			}
		};

		void syncSkills();

		return () => {
			cancelled = true;
			unsubscribe?.();
		};
	});

	function selectSkill(skill: SkillMetadata): void {
		const current = deps.getSelectedSkills();
		if (!current.some((s) => s.name === skill.name)) {
			deps.setSelectedSkills([...current, skill]);
		}
	}

	function removeSkill(index: number): void {
		deps.setSelectedSkills(deps.getSelectedSkills().filter((_, idx) => idx !== index));
	}

	return {
		get availableSkills() {
			return availableSkills;
		},
		selectSkill,
		removeSkill,
	};
}
