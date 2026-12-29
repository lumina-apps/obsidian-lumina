import { describe, it, expect, beforeEach } from 'vitest';
import {
	MAX_RESEARCH_PROGRESS_LOG_ENTRIES,
	appendResearchProgressLog,
	createInitialResearchState,
	getResearchState,
	patchResearchState,
	resetResearchStore,
} from './researchStore';

describe('researchStore', () => {
	beforeEach(() => {
		resetResearchStore();
	});

	it('초기 상태 생성 및 부분 업데이트를 수행한다', () => {
		const init = createInitialResearchState();
		expect(init.phase).toBe('idle');
		expect(init.scope).toBe('vault');
		expect(init.depth).toBe('quick');
		expect(init.templateId).toBe('briefing');
		expect(init.sessionId.startsWith('rs_')).toBe(true);

		patchResearchState({ topic: 'Knowledge Graph', depth: 'deep', phase: 'planning' });
		const current = getResearchState();
		expect(current.topic).toBe('Knowledge Graph');
		expect(current.depth).toBe('deep');
		expect(current.phase).toBe('planning');
	});

	it('appendResearchProgressLog는 최신 메시지를 갱신하고 최대 1,000건만 유지한다', () => {
		const overflowCount = MAX_RESEARCH_PROGRESS_LOG_ENTRIES + 5;
		for (let i = 1; i <= overflowCount; i++) {
			appendResearchProgressLog({
				step: 'collecting',
				message: `msg-${i}`,
				round: 1,
			});
		}

		const state = getResearchState();
		expect(state.progressMessage).toBe(`msg-${overflowCount}`);
		expect(state.progressLog).toHaveLength(MAX_RESEARCH_PROGRESS_LOG_ENTRIES);
		expect(state.progressLog[0].message).toBe('msg-6');
		expect(state.progressLog[MAX_RESEARCH_PROGRESS_LOG_ENTRIES - 1].message).toBe(`msg-${overflowCount}`);
	});

	it('resetResearchStore는 옵션에 따라 최근 세션과 선호 설정을 선택 보존한다', () => {
		patchResearchState({
			topic: 'Temp',
			scope: 'vault-web',
			depth: 'standard',
			templateId: 'comparison',
			customTemplatePath: 'Templates/c.md',
			targetFolder: 'Research',
			vaultFilter: 'folder',
			vaultFolderPath: 'Notes',
			recentSessions: [
				{
					id: 'rs_saved',
					topic: 'Saved',
					scope: 'vault',
					depth: 'quick',
					createdAt: 1,
					updatedAt: 2,
					evidenceCount: 3,
				},
			],
		});

		resetResearchStore({ preserveRecent: true, preservePrefs: true });
		const preserved = getResearchState();
		expect(preserved.topic).toBe('');
		expect(preserved.scope).toBe('vault-web');
		expect(preserved.depth).toBe('standard');
		expect(preserved.templateId).toBe('comparison');
		expect(preserved.customTemplatePath).toBe('Templates/c.md');
		expect(preserved.targetFolder).toBe('Research');
		expect(preserved.vaultFilter).toBe('folder');
		expect(preserved.vaultFolderPath).toBe('Notes');
		expect(preserved.recentSessions).toHaveLength(1);

		resetResearchStore();
		const wiped = getResearchState();
		expect(wiped.scope).toBe('vault');
		expect(wiped.recentSessions).toEqual([]);
	});
});
