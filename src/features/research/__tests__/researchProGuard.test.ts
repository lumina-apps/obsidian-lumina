import { describe, it, expect } from 'vitest';
import {
	getEffectiveResearchLimits,
	isProResearchTemplate,
	validateResearchRunOptions,
} from '../researchProGuard';

describe('researchProGuard', () => {
	it('enforces Free tier limits on depth, template, sub-questions, and MOC', () => {
		expect(isProResearchTemplate('briefing')).toBe(false);
		expect(isProResearchTemplate('comprehensive')).toBe(false);
		expect(isProResearchTemplate('comparison')).toBe(true);
		expect(isProResearchTemplate('custom')).toBe(true);

		expect(validateResearchRunOptions({ depth: 'quick', templateId: 'briefing', subQuestionsCount: 3, isPro: false }).allowed).toBe(true);
		expect(validateResearchRunOptions({ depth: 'standard', templateId: 'briefing', subQuestionsCount: 3, isPro: false }).lockedFeature).toBe('depth');
		expect(validateResearchRunOptions({ depth: 'quick', templateId: 'comparison', subQuestionsCount: 3, isPro: false }).lockedFeature).toBe('template');
		expect(validateResearchRunOptions({ depth: 'quick', templateId: 'briefing', subQuestionsCount: 4, isPro: false }).lockedFeature).toBe('subquestions');
		expect(validateResearchRunOptions({ depth: 'quick', templateId: 'briefing', subQuestionsCount: 3, enableMoc: true, isPro: false }).lockedFeature).toBe('moc');
	});

	it('unlocks multi-round, web full extract, and insight callouts for Pro', () => {
		const free = getEffectiveResearchLimits('deep', false);
		expect(free.maxRounds).toBe(1);
		expect(free.enableWebFullExtract).toBe(false);
		expect(free.enableInsightCallouts).toBe(false);
		expect(free.maxSubQuestions).toBe(3);

		const standard = getEffectiveResearchLimits('standard', true);
		expect(standard.maxRounds).toBe(2);
		expect(standard.enableWebFullExtract).toBe(true);
		expect(standard.enableInsightCallouts).toBe(true);
		expect(standard.maxSubQuestions).toBe(5);

		const deep = getEffectiveResearchLimits('deep', true);
		expect(deep.maxRounds).toBe(3);
		expect(deep.maxSubQuestions).toBe(8);
		expect(deep.maxVaultSources).toBe(40);
		expect(deep.maxWebSources).toBe(20);
	});
});
