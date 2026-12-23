import { describe, expect, it } from 'vitest';
import {
	ALL_THINKING_VERB_THEME_IDS,
	THINKING_VERB_THEMES,
	normalizeThinkingVerbThemes,
	pickThinkingVerb,
	verbsForThemes
} from './thinking-verbs.js';

describe('thinking-verbs', () => {
	it('defines 10 themes with 20 unique verbs each (200 unique verbs total)', () => {
		expect(THINKING_VERB_THEMES).toHaveLength(10);
		expect(ALL_THINKING_VERB_THEME_IDS).toHaveLength(10);

		const allVerbs = new Set<string>();
		for (const theme of THINKING_VERB_THEMES) {
			expect(theme.verbs).toHaveLength(20);
			for (const v of theme.verbs) {
				expect(v.trim()).toBe(v);
				expect(v.length).toBeGreaterThan(2);
				allVerbs.add(v);
			}
		}
		expect(allVerbs.size).toBe(200);
	});

	it('returns all 200 verbs when themes are omitted or empty, and exact subset when filtered', () => {
		expect(verbsForThemes()).toHaveLength(200);
		expect(verbsForThemes([])).toHaveLength(200);

		const culinaryOnly = verbsForThemes(['culinary']);
		expect(culinaryOnly).toHaveLength(20);
		expect(culinaryOnly).toContain('Caramelizing');
		expect(culinaryOnly).not.toContain('Spelunking');

		const twoThemes = verbsForThemes(['culinary', 'scifi']);
		expect(twoThemes).toHaveLength(40);
		expect(twoThemes).toContain('Caramelizing');
		expect(twoThemes).toContain('Terraforming');
	});

	it('pickThinkingVerb avoids repeating the excluded verb and respects selected themes', () => {
		const culinarySet = new Set(verbsForThemes(['culinary']));
		for (let i = 0; i < 30; i++) {
			const picked = pickThinkingVerb(['culinary'], 'Caramelizing');
			expect(culinarySet.has(picked)).toBe(true);
			expect(picked).not.toBe('Caramelizing');
		}
	});

	it('normalizeThinkingVerbThemes deduplicates, drops invalid entries, and returns undefined on empty', () => {
		expect(normalizeThinkingVerbThemes(['culinary', 'tech', 'culinary', 'bogus'])).toEqual(['culinary', 'tech']);
		expect(normalizeThinkingVerbThemes(['nope'])).toBeUndefined();
		expect(normalizeThinkingVerbThemes([])).toBeUndefined();
		expect(normalizeThinkingVerbThemes('culinary')).toBeUndefined();
	});
});
