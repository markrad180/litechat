import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Conversation, SearchHit } from '#lib/types.js';
import { folderBreadcrumb } from '#lib/folder-tree.js';
import { listFolders } from './folders.js';
import { getConversationsDir, onStorageSwitch } from './storage.js';

interface CachedConv {
	mtimeMs: number;
	id: string;
	title: string;
	titleLower: string;
	updatedAt: number;
	folderId: string | null;
	pinned: boolean;
	starred: boolean;
	// Only role === 'user' | 'assistant' with string content (excludes tool, system, reasoning)
	messages: { index: number; text: string; lower: string }[];
}

const cache = new Map<string, CachedConv>();
let cacheDir = '';

export function invalidateSearchCache(): void {
	cache.clear();
	cacheDir = '';
}

onStorageSwitch(invalidateSearchCache);

export function makeSnippet(text: string, terms: string[], maxLen = 120): string {
	const collapsed = text.replace(/\s+/g, ' ').trim();
	if (!collapsed) return '';
	if (collapsed.length <= maxLen) return collapsed;

	const lower = collapsed.toLowerCase();
	let firstIdx = -1;
	for (const term of terms) {
		const idx = lower.indexOf(term);
		if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
			firstIdx = idx;
		}
	}
	if (firstIdx === -1) firstIdx = 0;

	let start = Math.max(0, firstIdx - 35);
	let end = Math.min(collapsed.length, start + maxLen);
	if (end === collapsed.length) {
		start = Math.max(0, collapsed.length - maxLen);
	}

	// Trim cleanly to word boundaries
	if (start > 0) {
		const sp = collapsed.indexOf(' ', start);
		if (sp !== -1 && sp < firstIdx && sp - start < 20) start = sp + 1;
	}
	if (end < collapsed.length) {
		const sp = collapsed.lastIndexOf(' ', end);
		if (sp > start + 20) end = sp;
	}

	const prefix = start > 0 ? '…' : '';
	const suffix = end < collapsed.length ? '…' : '';
	return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`;
}

async function syncCache(): Promise<void> {
	const dir = getConversationsDir();
	if (dir !== cacheDir) {
		cache.clear();
		cacheDir = dir;
	}

	let files: string[];
	try {
		files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json') && !f.includes('.tmp-'));
	} catch {
		cache.clear();
		return;
	}

	const presentIds = new Set<string>();
	await Promise.all(
		files.map(async (f) => {
			const fullPath = path.join(dir, f);
			try {
				const st = await fs.stat(fullPath);
				const idGuess = f.slice(0, -5);
				presentIds.add(idGuess);
				const existing = cache.get(idGuess);
				if (existing && existing.mtimeMs === st.mtimeMs) return;

				const conv = JSON.parse(await fs.readFile(fullPath, 'utf8')) as Conversation;
				if (!conv || typeof conv.id !== 'string' || !Array.isArray(conv.messages) || conv.messages.length === 0) {
					cache.delete(idGuess);
					return;
				}
				const msgs: { index: number; text: string; lower: string }[] = [];
				for (let i = 0; i < conv.messages.length; i++) {
					const m = conv.messages[i];
					if ((m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content) {
						msgs.push({ index: i, text: m.content, lower: m.content.toLowerCase() });
					}
				}
				const title = typeof conv.title === 'string' ? conv.title : 'New chat';
				cache.set(conv.id, {
					mtimeMs: st.mtimeMs,
					id: conv.id,
					title,
					titleLower: title.toLowerCase(),
					updatedAt: typeof conv.updatedAt === 'number' ? conv.updatedAt : 0,
					folderId: conv.folderId ?? null,
					pinned: Boolean(conv.pinned),
					starred: Boolean(conv.starred),
					messages: msgs
				});
				presentIds.add(conv.id);
			} catch {
				// skip unreadable/corrupt file
			}
		})
	);

	for (const id of cache.keys()) {
		if (!presentIds.has(id)) cache.delete(id);
	}
}

export async function searchConversations(opts: {
	query: string;
	starred?: boolean;
	limit?: number;
}): Promise<SearchHit[]> {
	const normalizedQuery = opts.query.trim().toLowerCase();
	const terms = [...new Set(normalizedQuery.split(/\s+/).filter(Boolean))];
	if (terms.length === 0) return [];

	await syncCache();
	const folders = await listFolders();
	const folderById = new Map(folders.map((f) => [f.id, f]));

	const scored: { tier: number; hit: SearchHit }[] = [];

	for (const entry of cache.values()) {
		if (opts.starred && !entry.starred) continue;

		// AND semantics across title + all user/assistant messages
		const allPresent = terms.every(
			(t) => entry.titleLower.includes(t) || entry.messages.some((m) => m.lower.includes(t))
		);
		if (!allPresent) continue;

		let tier = 1;
		let matchType: 'title' | 'message' = 'message';
		let messageIndex: number | undefined;
		let snippet: string | undefined;

		if (entry.titleLower === normalizedQuery || entry.titleLower.startsWith(normalizedQuery)) {
			tier = 4;
			matchType = 'title';
		} else if (terms.every((t) => entry.titleLower.includes(t))) {
			tier = 3;
			matchType = 'title';
		} else {
			// Check Tier 2: a single message contains EVERY term (pick most recent)
			let bestAllMsg: { index: number; text: string; lower: string } | undefined;
			for (let i = entry.messages.length - 1; i >= 0; i--) {
				const m = entry.messages[i];
				if (terms.every((t) => m.lower.includes(t))) {
					bestAllMsg = m;
					break;
				}
			}
			if (bestAllMsg) {
				tier = 2;
				matchType = 'message';
				messageIndex = bestAllMsg.index;
				snippet = makeSnippet(bestAllMsg.text, terms);
			} else {
				// Tier 1: terms spread across title + messages; pick most recent message matching any term
				let bestAnyMsg: { index: number; text: string; lower: string } | undefined;
				for (let i = entry.messages.length - 1; i >= 0; i--) {
					const m = entry.messages[i];
					if (terms.some((t) => m.lower.includes(t))) {
						bestAnyMsg = m;
						break;
					}
				}
				tier = 1;
				matchType = 'message';
				if (bestAnyMsg) {
					messageIndex = bestAnyMsg.index;
					snippet = makeSnippet(bestAnyMsg.text, terms);
				}
			}
		}

		scored.push({
			tier,
			hit: {
				id: entry.id,
				title: entry.title,
				updatedAt: entry.updatedAt,
				folderId: entry.folderId,
				folderPath: folderBreadcrumb(entry.folderId, folderById),
				pinned: entry.pinned,
				starred: entry.starred,
				matchType,
				...(messageIndex !== undefined ? { messageIndex } : {}),
				...(snippet !== undefined ? { snippet } : {}),
				matchedTerms: terms
			}
		});
	}

	scored.sort((a, b) => b.tier - a.tier || b.hit.updatedAt - a.hit.updatedAt);
	const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 100);
	return scored.slice(0, limit).map((s) => s.hit);
}
