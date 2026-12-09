import { describe, expect, it } from 'vitest';
import type { Folder } from './types.js';
import {
	canMoveFolder,
	folderBreadcrumb,
	folderDepth,
	folderNameCompare,
	isDescendant,
	normalizeFolders,
	subtreeHeight
} from './folder-tree.js';

function f(id: string, name: string, parentId: string | null = null): Folder {
	return { id, name, parentId, collapsed: false, createdAt: 1, updatedAt: 1 };
}

describe('folder-tree', () => {
	it('sorts folder names naturally and case-insensitively', () => {
		const list = [f('1', 'beta'), f('2', 'Alpha'), f('3', 'item 10'), f('4', 'item 2')];
		expect(list.sort(folderNameCompare).map((x) => x.name)).toEqual(['Alpha', 'beta', 'item 2', 'item 10']);
	});

	it('computes depth, subtree height, descendants, and breadcrumbs', () => {
		const folders = [f('a', 'Work'), f('b', 'Q4', 'a'), f('c', 'Reports', 'b')];
		const byId = new Map(folders.map((x) => [x.id, x]));
		expect(folderDepth('a', byId)).toBe(1);
		expect(folderDepth('b', byId)).toBe(2);
		expect(folderDepth('c', byId)).toBe(3);

		expect(subtreeHeight('a', folders)).toBe(3);
		expect(subtreeHeight('b', folders)).toBe(2);
		expect(subtreeHeight('c', folders)).toBe(1);

		expect(isDescendant('c', 'a', byId)).toBe(true);
		expect(isDescendant('a', 'a', byId)).toBe(true);
		expect(isDescendant('a', 'c', byId)).toBe(false);

		expect(folderBreadcrumb('c', byId)).toBe('Work / Q4 / Reports');
		expect(folderBreadcrumb(null, byId)).toBeUndefined();
	});

	it('validates canMoveFolder against cycles and max depth 5', () => {
		const folders = [
			f('a', 'A'),
			f('b', 'B', 'a'),
			f('c', 'C'),
			f('d', 'D', 'c'),
			f('e', 'E', 'd'),
			f('g', 'G', 'e')
		];
		// Moving 'a' (height 2) under 'g' (depth 4) -> depth 6 -> forbidden
		expect(canMoveFolder('a', 'g', folders)).toBe(false);
		// Moving 'a' (height 2) under 'e' (depth 3) -> depth 5 -> allowed
		expect(canMoveFolder('a', 'e', folders)).toBe(true);
		// Moving 'a' under its own child 'b' -> cycle -> forbidden
		expect(canMoveFolder('a', 'b', folders)).toBe(false);
		// Moving 'b' to root -> always allowed
		expect(canMoveFolder('b', null, folders)).toBe(true);
	});

	it('normalizes orphaned parentIds and breaks sync-induced cycles', () => {
		const normalized = normalizeFolders([
			f('orphan', 'Orphan', 'missing'),
			f('x', 'X', 'y'),
			f('y', 'Y', 'x')
		]);
		const byId = new Map(normalized.map((item) => [item.id, item]));
		expect(byId.get('orphan')?.parentId).toBeNull();
		// Cycle broken: at least one of x/y promoted to null
		expect(byId.get('x')?.parentId === null || byId.get('y')?.parentId === null).toBe(true);
	});
});
