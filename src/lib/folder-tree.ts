import type { Folder } from './types.js';

export const MAX_FOLDER_DEPTH = 5;

export function folderNameCompare(a: { name: string }, b: { name: string }): number {
	return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
}

export function normalizeFolders(folders: Folder[]): Folder[] {
	const copy: Folder[] = folders
		.filter((f) => f && typeof f.id === 'string' && typeof f.name === 'string')
		.map((f) => ({
			...f,
			parentId: typeof f.parentId === 'string' && f.parentId ? f.parentId : null,
			collapsed: Boolean(f.collapsed)
		}));

	const byId = new Map(copy.map((f) => [f.id, f]));

	// 1. Orphaned parentId -> promote to root
	for (const f of copy) {
		if (f.parentId !== null && !byId.has(f.parentId)) {
			f.parentId = null;
		}
	}

	// 2. Break any sync-induced cycles by promoting the cycle-closing node to root
	for (const f of copy) {
		const seen = new Set<string>([f.id]);
		let cur: Folder | undefined = f;
		while (cur && cur.parentId !== null) {
			if (seen.has(cur.parentId)) {
				cur.parentId = null;
				break;
			}
			seen.add(cur.parentId);
			cur = byId.get(cur.parentId);
		}
	}

	// 3. Enforce MAX_FOLDER_DEPTH (if external sync created depth > 3, promote offending node to root)
	for (const f of copy) {
		if (folderDepth(f.id, byId) > MAX_FOLDER_DEPTH) {
			f.parentId = null;
		}
	}

	return copy.sort(folderNameCompare);
}

export function folderDepth(folderId: string, byId: Map<string, Folder>): number {
	let depth = 0;
	const seen = new Set<string>();
	let curId: string | null = folderId;
	while (curId !== null) {
		if (seen.has(curId)) break;
		seen.add(curId);
		const node = byId.get(curId);
		if (!node) break;
		depth++;
		curId = node.parentId;
	}
	return depth;
}

export function subtreeHeight(folderId: string, folders: Folder[]): number {
	const childrenByParent = new Map<string | null, Folder[]>();
	for (const f of folders) {
		const list = childrenByParent.get(f.parentId) ?? [];
		list.push(f);
		childrenByParent.set(f.parentId, list);
	}
	const visited = new Set<string>();
	function walk(id: string): number {
		if (visited.has(id)) return 0;
		visited.add(id);
		const kids = childrenByParent.get(id) ?? [];
		if (kids.length === 0) return 1;
		let maxKid = 0;
		for (const k of kids) {
			const h = walk(k.id);
			if (h > maxKid) maxKid = h;
		}
		return 1 + maxKid;
	}
	return walk(folderId);
}

export function isDescendant(candidateParentId: string, folderId: string, byId: Map<string, Folder>): boolean {
	if (candidateParentId === folderId) return true;
	const seen = new Set<string>();
	let curId: string | null = candidateParentId;
	while (curId !== null) {
		if (seen.has(curId)) break;
		seen.add(curId);
		const node = byId.get(curId);
		if (!node) break;
		if (node.parentId === folderId) return true;
		curId = node.parentId;
	}
	return false;
}

export function canMoveFolder(folderId: string, newParentId: string | null, folders: Folder[]): boolean {
	const byId = new Map(folders.map((f) => [f.id, f]));
	if (!byId.has(folderId)) return false;
	if (newParentId === null) return true;
	if (!byId.has(newParentId)) return false;
	if (isDescendant(newParentId, folderId, byId)) return false;
	return folderDepth(newParentId, byId) + subtreeHeight(folderId, folders) <= MAX_FOLDER_DEPTH;
}

export function folderBreadcrumb(folderId: string | null | undefined, byId: Map<string, Folder>): string | undefined {
	if (!folderId) return undefined;
	const parts: string[] = [];
	const seen = new Set<string>();
	let curId: string | null = folderId;
	while (curId !== null) {
		if (seen.has(curId)) break;
		seen.add(curId);
		const node = byId.get(curId);
		if (!node) break;
		parts.unshift(node.name);
		curId = node.parentId;
	}
	return parts.length ? parts.join(' / ') : undefined;
}
