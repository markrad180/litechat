import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Conversation, ConversationMeta, ReasoningLevel } from '#lib/types.js';
import { getConversationsDir, writeJsonAtomic } from './storage.js';

export type ConversationChangeEvent =
	| { type: 'upsert'; conv: Conversation; mtimeMs?: number }
	| { type: 'delete'; id: string };

const changeListeners: ((ev: ConversationChangeEvent) => void)[] = [];
export function onConversationChange(fn: (ev: ConversationChangeEvent) => void): void {
	changeListeners.push(fn);
}

function notifyConversationChange(ev: ConversationChangeEvent): void {
	for (const fn of changeListeners) {
		try {
			fn(ev);
		} catch {
			/* listener errors must not break persistence */
		}
	}
}

function fileFor(id: string): string {
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) throw new Error(`Invalid conversation id: ${id}`);
	return path.join(getConversationsDir(), `${id}.json`);
}

async function write(conv: Conversation): Promise<void> {
	const dest = fileFor(conv.id);
	await writeJsonAtomic(dest, conv);
	let mtimeMs: number | undefined;
	try {
		mtimeMs = (await fs.stat(dest)).mtimeMs;
	} catch {
		/* fallback: next sync will stat */
	}
	notifyConversationChange({ type: 'upsert', conv, mtimeMs });
}

export async function listConversations(): Promise<ConversationMeta[]> {
	const dir = getConversationsDir();
	await fs.mkdir(dir, { recursive: true });
	const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json') && !f.includes('.tmp-'));
	const convs = (
		await Promise.all(
			files.map(async (f) => {
				try {
					return JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as Conversation;
				} catch {
					return null; // unreadable/corrupt file — skip, don't crash the list
				}
			})
		)
	).filter((c): c is Conversation => c !== null);
	return convs
		.filter((c) => (c.messages?.length ?? 0) > 0) // empty chats (no messages) aren't listed
		.sort((a, b) => b.updatedAt - a.updatedAt)
		.map(({ id, title, updatedAt, model, folderId, pinned, starred }) => ({
			id,
			title,
			updatedAt,
			model,
			folderId: folderId ?? null,
			pinned: Boolean(pinned),
			starred: Boolean(starred)
		}));
}

// ponytail: backfill v3/v5 fields on old files at the single read path
function withDefaults(c: Conversation): Conversation {
	c.webTools ??= true;
	c.reasoning ??= 'medium';
	c.attachments ??= [];
	c.folderId ??= null;
	c.pinned ??= false;
	c.starred ??= false;
	return c;
}

export async function getConversation(id: string): Promise<Conversation> {
	try {
		return withDefaults(JSON.parse(await fs.readFile(fileFor(id), 'utf8')) as Conversation);
	} catch {
		throw new Error(`Conversation ${id} not found`);
	}
}

export async function createConversation(p: {
	title?: string;
	model?: string;
	webTools?: boolean;
	reasoning?: ReasoningLevel;
	folderId?: string | null;
}): Promise<Conversation> {
	const now = Date.now();
	const conv: Conversation = {
		id: randomUUID(),
		title: p.title?.trim() || 'New chat',
		createdAt: now,
		updatedAt: now,
		model: p.model,
		messages: [],
		webTools: p.webTools ?? true,
		reasoning: p.reasoning ?? 'medium',
		folderId: p.folderId ?? null,
		pinned: false,
		starred: false
	};
	await write(conv);
	return conv;
}

export async function updateConversation(
	id: string,
	patch: Partial<
		Pick<
			Conversation,
			'title' | 'model' | 'lastModel' | 'messages' | 'attachments' | 'webTools' | 'reasoning' | 'folderId' | 'pinned' | 'starred'
		>
	>,
	touch = true // false = no activity bump (model-only / metadata patches must not re-sort the sidebar)
): Promise<Conversation> {
	const conv = await getConversation(id);
	const updated: Conversation = { ...conv, ...patch, id, ...(touch ? { updatedAt: Date.now() } : {}) };
	await write(updated);
	return updated;
}

export async function deleteConversation(id: string): Promise<void> {
	await fs.unlink(fileFor(id)).catch(() => {});
	// attachments live in a per-conversation dir; the JSON filter above ignores it
	await fs.rm(path.join(getConversationsDir(), id), { recursive: true, force: true }).catch(() => {});
	notifyConversationChange({ type: 'delete', id });
}
