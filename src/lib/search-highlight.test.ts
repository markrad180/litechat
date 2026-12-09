import { describe, expect, it } from 'vitest';
import { splitHighlight } from './search-highlight.js';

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
});
