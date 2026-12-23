import { describe, expect, it } from 'vitest';
import { clearSearchFilters, extractSearchFilters, setSearchFilter } from './search-filters.js';

describe('search-filters', () => {
	it('extracts recognized operators while preserving text, quotes, and trailing spaces', () => {
		const res = extractSearchFilters('folder:"Work / Q4" has:file from:assistant in:title "dark mode" burger ');
		expect(res.filters).toEqual({
			folder: 'Work / Q4',
			has: 'file',
			from: 'assistant',
			inTitle: true
		});
		expect(res.filterCount).toBe(4);
		expect(res.textQuery).toBe('"dark mode" burger ');
	});

	it('ignores unrecognized colon tokens like URLs, ports, and timestamps and operators inside quotes', () => {
		const res = extractSearchFilters('http://localhost:8080 10:30 "from:user"');
		expect(res.filters).toEqual({});
		expect(res.filterCount).toBe(0);
		expect(res.textQuery).toBe('http://localhost:8080 10:30 "from:user"');
	});

	it('normalizes aliases like has:images, from:me, is:starred', () => {
		const res = extractSearchFilters('has:images from:me is:starred cats');
		expect(res.filters).toEqual({
			has: 'image',
			from: 'user',
			starred: true
		});
		expect(res.filterCount).toBe(3);
		expect(res.textQuery).toBe('cats');
	});

	it('adds, updates, and removes filter operators cleanly with setSearchFilter and clearSearchFilters', () => {
		let q = 'burger';
		q = setSearchFilter(q, 'folder', 'Work / Q4');
		expect(q).toBe('folder:"Work / Q4" burger');

		q = setSearchFilter(q, 'has', 'file');
		expect(q).toBe('has:file folder:"Work / Q4" burger');

		// Replacing an existing operator replaces it without duplicating
		q = setSearchFilter(q, 'has', 'image');
		expect(q).toBe('has:image folder:"Work / Q4" burger');

		// Removing an operator leaves the rest intact
		q = setSearchFilter(q, 'folder', undefined);
		expect(q).toBe('has:image burger');

		expect(clearSearchFilters(q)).toBe('burger');
	});
});
