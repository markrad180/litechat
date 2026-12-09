import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFolder, deleteFolder, FolderError, listFolders, updateFolder } from './folders.js';
import { createConversation, getConversation, updateConversation } from './conversations.js';

describe('folders persistence', () => {
	let tmpDir: string;
	let savedFoldersEnv: string | undefined;
	let savedDataDirEnv: string | undefined;

	beforeEach(() => {
		savedFoldersEnv = process.env.LITECHAT_FOLDERS;
		savedDataDirEnv = process.env.LITECHAT_DATA_DIR;
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'litechat-folders-test-'));
		process.env.LITECHAT_FOLDERS = path.join(tmpDir, 'folders.json');
		process.env.LITECHAT_DATA_DIR = path.join(tmpDir, 'conversations');
		mkdirSync(process.env.LITECHAT_DATA_DIR, { recursive: true });
	});

	afterEach(() => {
		if (savedFoldersEnv === undefined) delete process.env.LITECHAT_FOLDERS;
		else process.env.LITECHAT_FOLDERS = savedFoldersEnv;
		if (savedDataDirEnv === undefined) delete process.env.LITECHAT_DATA_DIR;
		else process.env.LITECHAT_DATA_DIR = savedDataDirEnv;
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it('creates nested folders up to depth 5 and rejects depth 6', async () => {
		const f1 = await createFolder({ name: 'L1' });
		const f2 = await createFolder({ name: 'L2', parentId: f1.id });
		const f3 = await createFolder({ name: 'L3', parentId: f2.id });
		const f4 = await createFolder({ name: 'L4', parentId: f3.id });
		const f5 = await createFolder({ name: 'L5', parentId: f4.id });
		expect((await listFolders()).map((x) => x.id)).toHaveLength(5);

		await expect(createFolder({ name: 'L6', parentId: f5.id })).rejects.toThrow(FolderError);
	});

	it('rejects duplicate sibling names (case-insensitive) with 409', async () => {
		await createFolder({ name: 'Work' });
		try {
			await createFolder({ name: 'work' });
			expect.unreachable();
		} catch (e) {
			expect(e).toBeInstanceOf(FolderError);
			expect((e as FolderError).status).toBe(409);
		}
	});

	it('rejects cyclic moves and subtree depth overflow', async () => {
		const a = await createFolder({ name: 'A' });
		const b = await createFolder({ name: 'B', parentId: a.id });
		const c = await createFolder({ name: 'C' });
		const d = await createFolder({ name: 'D', parentId: c.id });
		const e = await createFolder({ name: 'E', parentId: d.id });
		const g = await createFolder({ name: 'G', parentId: e.id });

		await expect(updateFolder(a.id, { parentId: b.id })).rejects.toThrow(FolderError);
		await expect(updateFolder(a.id, { parentId: g.id })).rejects.toThrow(FolderError);

		// Moving A (height 2) under E (depth 3) is valid (depth 5)
		const moved = await updateFolder(a.id, { parentId: e.id });
		expect(moved.parentId).toBe(e.id);
	});

	it('deletes folder non-destructively: reparents children and conversations without bumping updatedAt', async () => {
		const parent = await createFolder({ name: 'Parent' });
		const mid = await createFolder({ name: 'Mid', parentId: parent.id });
		const child = await createFolder({ name: 'Child', parentId: mid.id });

		const conv = await createConversation({ title: 'In Mid', folderId: mid.id });
		await updateConversation(conv.id, { messages: [{ role: 'user', content: 'hi' }] }, false);
		const before = await getConversation(conv.id);

		const res = await deleteFolder(mid.id);
		expect(res).toEqual({ ok: true, reparentedTo: parent.id });

		const remaining = await listFolders();
		expect(remaining.find((f) => f.id === mid.id)).toBeUndefined();
		expect(remaining.find((f) => f.id === child.id)?.parentId).toBe(parent.id);

		const after = await getConversation(conv.id);
		expect(after.folderId).toBe(parent.id);
		expect(after.updatedAt).toBe(before.updatedAt);
	});

	it('serializes concurrent mutations without losing updates', async () => {
		const created = await Promise.all([
			createFolder({ name: 'One' }),
			createFolder({ name: 'Two' }),
			createFolder({ name: 'Three' }),
			createFolder({ name: 'Four' })
		]);
		expect(created).toHaveLength(4);
		expect(await listFolders()).toHaveLength(4);
	});
});
