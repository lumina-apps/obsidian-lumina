import { describe, it, expect } from 'vitest';
import { verifyAndFormatCitations } from '../engine/citationVerifier';
import type { ResearchEvidenceItem } from '../../../shared/types/research.types';

const SAMPLE_EVIDENCE: ResearchEvidenceItem[] = [
	{
		id: 'E1',
		sourceType: 'vault',
		title: 'PKM Notes',
		path: 'Notes/PKM Notes.md',
		content: 'Vault content',
		snippet: 'Vault content',
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	},
	{
		id: 'E2',
		sourceType: 'web',
		title: 'Web Article',
		url: 'https://example.org/article',
		domain: 'example.org',
		content: 'Web content',
		snippet: 'Web content',
		extractStatus: 'full',
		subQuestionIds: ['q1'],
		selected: true,
	},
	{
		id: 'E3',
		sourceType: 'web',
		title: 'Unused Web',
		url: 'https://unused.example.org/x',
		domain: 'unused.example.org',
		content: 'Unused',
		snippet: 'Unused',
		extractStatus: 'snippet',
		subQuestionIds: ['q2'],
		selected: true,
	},
];

describe('verifyAndFormatCitations', () => {
	it('replaces vault IDs with wikilinks, web IDs with sequential numbers, and strips hallucinations', () => {
		const raw = 'Obsidian helps [E1]. Research shows [E2] and maybe [E99] .';
		const result = verifyAndFormatCitations(raw, SAMPLE_EVIDENCE);

		expect(result.verifiedMarkdown).toBe('Obsidian helps [[PKM Notes]]. Research shows [1] and maybe.');
		expect(result.usedEvidenceIds).toEqual(['E1', 'E2']);
		expect(result.unusedEvidenceIds).toEqual(['E3']);
		expect(result.strippedHallucinatedIds).toEqual(['E99']);
		expect(result.webCitationNumbers).toEqual({ E2: 1 });
		expect(result.referencesMarkdown).toContain('### Vault Notes');
		expect(result.referencesMarkdown).toContain('- [[PKM Notes]]');
		expect(result.referencesMarkdown).toContain('### Web Sources');
		expect(result.referencesMarkdown).toContain('1. [Web Article](https://example.org/article) — example.org');
		expect(result.referencesMarkdown).not.toContain('Unused Web');
	});
});
