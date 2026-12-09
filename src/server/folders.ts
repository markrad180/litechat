import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Conversation, Folder } from '#lib/types.js';
import {
	canMoveFolder,
	folderDepth,
	folderNameCompare,
	MAX_FOLDER_DEPTH,
	normalizeFolders
} from '#lib/folder-tree.js';
import { getConversationsDir, getFoldersPath, writeJsonAtomic } from './storage.js';
import { updateConversation } from './conversations.js';

export class FolderError extends Error {
	status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = 'FolderError';
		this.status = status;
	}
}

let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(fn: () => Promise<T>): Promise<T> {
	const next = queue.then(fn, fn);
	queue = next.catch(() => {});
	return next;
}

async function readFoldersRaw(): Promise<Folder[]> {
	const file = getFoldersPath();
	try {
		const raw = JSON.parse(await fs.readFile(file, 'utf8')) as { folders?: unknown };
		if (!Array.isArray(raw?.folders)) return [];
		return normalizeFolders(raw.folders as Folder[]);
	} catch {
		return [];
	}
}

async function writeFolders(folders: Folder[]): Promise<void> {
	await writeJsonAtomic(getFoldersPath(), { folders: [...folders].sort(folderNameCompare) });
}

export async function listFolders(): Promise<Folder[]> {
	return readFoldersRaw();
}

export function createFolder(input: { name: string; parentId?: string | null }): Promise<Folder> {
	return serialize(async () => {
		const name = typeof input.name === 'string' ? input.name.trim() : '';
		if (!name || name.length > 80) {
			throw new FolderError('Folder name must be 1–80 characters', 400);
		}
		const parentId = input.parentId ?? null;
		if (parentId !== null && typeof parentId !== 'string') {
			throw new FolderError('Invalid parentId', 400);
		}

		const folders = await readFoldersRaw();
		const byId = new Map(folders.map((f) => [f.id, f]));

		if (parentId !== null) {
			if (!byId.has(parentId)) {
				throw new FolderError('Parent folder not found', 400);
			}
			if (folderDepth(parentId, byId) >= MAX_FOLDER_DEPTH) {
				throw new FolderError(`Maximum folder depth is ${MAX_FOLDER_DEPTH}`, 400);
			}
		}

		const lower = name.toLowerCase();
		if (folders.some((f) => f.parentId === parentId && f.name.toLowerCase() === lower)) {
			throw new FolderError('A folder with that name already exists here', 409);
		}

		const now = Date.now();
		const folder: Folder = {
			id: randomUUID(),
			name,
			parentId,
			collapsed: false,
			createdAt: now,
			updatedAt: now
		};
		await writeFolders([...folders, folder]);
		return folder;
	});
}

export function updateFolder(
	id: string,
	patch: { name?: string; parentId?: string | null; collapsed?: boolean }
): Promise<Folder> {
	return serialize(async () => {
		const folders = await readFoldersRaw();
		const idx = folders.findIndex((f) => f.id === id);
		if (idx === -1) {
			throw new FolderError('Folder not found', 404);
		}
		const target = folders[idx];

		let nextName = target.name;
		if (patch.name !== undefined) {
			if (typeof patch.name !== 'string') throw new FolderError('Invalid folder name', 400);
			const trimmed = patch.name.trim();
			if (!trimmed || trimmed.length > 80) {
				throw new FolderError('Folder name must be 1–80 characters', 400);
			}
			nextName = trimmed;
		}

		let nextParentId = target.parentId;
		if (patch.parentId !== undefined) {
			if (patch.parentId !== null && typeof patch.parentId !== 'string') {
				throw new FolderError('Invalid parentId', 400);
			}
			nextParentId = patch.parentId;
			if (!canMoveFolder(id, nextParentId, folders)) {
				throw new FolderError(`Cannot move folder here (cycle or max depth ${MAX_FOLDER_DEPTH} exceeded)`, 400);
			}
		}

		const nameOrParentChanged = nextName !== target.name || nextParentId !== target.parentId;
		if (nameOrParentChanged) {
			const lower = nextName.toLowerCase();
			if (folders.some((f) => f.id !== id && f.parentId === nextParentId && f.name.toLowerCase() === lower)) {
				throw new FolderError('A folder with that name already exists here', 409);
			}
		}

		let nextCollapsed = Boolean(target.collapsed);
		if (patch.collapsed !== undefined) {
			if (typeof patch.collapsed !== 'boolean') {
				throw new FolderError('collapsed must be a boolean', 400);
			}
			nextCollapsed = patch.collapsed;
		}

		const updated: Folder = {
			...target,
			name: nextName,
			parentId: nextParentId,
			collapsed: nextCollapsed,
			updatedAt: nameOrParentChanged ? Date.now() : target.updatedAt
		};

		const nextFolders = folders.map((f) => (f.id === id ? updated : f));
		await writeFolders(nextFolders);
		return updated;
	});
}

export async function deleteFolder(id: string): Promise<{ ok: true; reparentedTo: string | null }> {
	const reparentedTo = await serialize(async () => {
		const folders = await readFoldersRaw();
		const target = folders.find((f) => f.id === id);
		if (!target) {
			throw new FolderError('Folder not found', 404);
		}
		const nextFolders = folders
			.filter((f) => f.id !== id)
			.map((f) => (f.parentId === id ? { ...f, parentId: target.parentId, updatedAt: Date.now() } : f));
		await writeFolders(nextFolders);
		return target.parentId;
	});

	// Reparent conversations that belonged to the deleted folder without bumping updatedAt
	const convDir = getConversationsDir();
	try {
		const files = (await fs.readdir(convDir)).filter((f) => f.endsWith('.json') && !f.includes('.tmp-'));
		for (const f of files) {
			try {
				const raw = JSON.parse(await fs.readFile(path.join(convDir, f), 'utf8')) as Conversation;
				if (raw?.id && raw.folderId === id) {
					await updateConversation(raw.id, { folderId: reparentedTo }, false);
				}
			} catch {
				/* skip corrupt */
			}
		}
	} catch {
		/* conversations dir may not exist yet */
	}

	return { ok: true, reparentedTo };
}
