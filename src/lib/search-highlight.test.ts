import { describe, expect, it } from 'vitest';
import { foldText, splitHighlight, splitJumpHighlight } from './search-highlight.js';

describe('splitHighlight', () => {
	it('splits text into plain and highlighted segments case-insensitively', () => {
		expect(splitHighlight('Hello SvelteKit World', ['sveltekit'])).toEqual([
			{ text: 'Hello ', hit: false },
			{ text: 'SvelteKit', hit: true },
			{ text: ' World', hit: false }
		]);
	});

	it('merges overlapping terms and handles regex metacharacters safely', () => {
		expect(splitHighlight('Using c++ and $state(0) safely', ['c++', '$state(0)', 'state'])).toEqual([
			{ text: 'Using ', hit: false },
			{ text: 'c++', hit: true },
			{ text: ' and ', hit: false },
			{ text: '$state(0)', hit: true },
			{ text: ' safely', hit: false }
		]);
	});

	it('preserves raw HTML characters as literal text (never interprets HTML)', () => {
		const res = splitHighlight('<img onerror=alert(1)> test', ['test']);
		expect(res).toEqual([
			{ text: '<img onerror=alert(1)> ', hit: false },
			{ text: 'test', hit: true }
		]);
	});

	it('respects word boundaries so short terms do not highlight mid-word substrings', () => {
		expect(
			splitHighlight('Use dark mode for this model, not remodel', ['mode'], { wordBoundary: true })
		).toEqual([
			{ text: 'Use dark ', hit: false },
			{ text: 'mode', hit: true },
			{ text: ' for this model, not remodel', hit: false }
		]);
	});

	it('highlights word-start prefixes without matching mid-word substrings', () => {
		expect(
			splitHighlight('remodel the model and mode', ['mod'], {
				wordBoundary: true,
				prefixTerms: ['mod']
			})
		).toEqual([
			{ text: 'remodel the ', hit: false },
			{ text: 'mod', hit: true },
			{ text: 'el and ', hit: false },
			{ text: 'mod', hit: true },
			{ text: 'e', hit: false }
		]);
	});

	it('highlights contiguous phrases (including hyphenated forms) and diacritics accurately', () => {
		expect(
			splitHighlight('Try our Café Latté in dark-mode!', ['cafe', 'latte', 'dark', 'mode'], {
				wordBoundary: true,
				phrases: ['cafe latte', 'dark mode']
			})
		).toEqual([
			{ text: 'Try our ', hit: false },
			{ text: 'Café Latté', hit: true },
			{ text: ' in ', hit: false },
			{ text: 'dark-mode', hit: true },
			{ text: '!', hit: false }
		]);
	});

	it('marks phrase hits distinctly in splitJumpHighlight for primary scroll targeting', () => {
		const segs = splitJumpHighlight('dark theme then dark mode', ['dark', 'mode'], {
			wordBoundary: true,
			phrases: ['dark mode']
		});
		expect(segs).toEqual([
			{ text: 'dark', hit: true, phraseHit: false, termKey: 'dark' },
			{ text: ' theme then ', hit: false },
			{ text: 'dark mode', hit: true, phraseHit: true, termKey: 'dark mode' }
		]);
	});

	it('folds diacritics and smart quotes cleanly', () => {
		expect(foldText('“Café” & Naïve’s')).toBe('"cafe" & naive\'s');
	});
});
