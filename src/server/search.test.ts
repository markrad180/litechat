import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { invalidateSearchCache, searchConversations } from './search.js';

describe('searchConversations', () => {
	let tmpDir: string;
	let convDir: string;
	let savedDataDir: string | undefined;
	let savedFolders: string | undefined;

	function writeConv(id: string, conv: Record<string, unknown>, mtimeOffsetSec = 0) {
		const file = path.join(convDir, `${id}.json`);
		writeFileSync(file, JSON.stringify({ id, createdAt: 1, updatedAt: 100, ...conv }));
		if (mtimeOffsetSec !== 0) {
			const t = new Date(Date.now() + mtimeOffsetSec * 1000);
			utimesSync(file, t, t);
		}
	}

	beforeEach(() => {
		savedDataDir = process.env.LITECHAT_DATA_DIR;
		savedFolders = process.env.LITECHAT_FOLDERS;
		tmpDir = mkdtempSync(path.join(os.tmpdir(), 'litechat-search-test-'));
		convDir = path.join(tmpDir, 'conversations');
		mkdirSync(convDir, { recursive: true });
		process.env.LITECHAT_DATA_DIR = convDir;
		process.env.LITECHAT_FOLDERS = path.join(tmpDir, 'folders.json');
		invalidateSearchCache();
	});

	afterEach(() => {
		invalidateSearchCache();
		if (savedDataDir === undefined) delete process.env.LITECHAT_DATA_DIR;
		else process.env.LITECHAT_DATA_DIR = savedDataDir;
		if (savedFolders === undefined) delete process.env.LITECHAT_FOLDERS;
		else process.env.LITECHAT_FOLDERS = savedFolders;
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it('ranks hits across all 4 tiers and enforces AND semantics', async () => {
		// Tier 4: title startsWith full query
		writeConv('t4', {
			title: 'Svelte runes guide',
			updatedAt: 10,
			messages: [{ role: 'user', content: 'hi' }]
		});
		// Tier 3: all terms in title (not prefix)
		writeConv('t3', {
			title: 'Deep dive into runes with Svelte',
			updatedAt: 20,
			messages: [{ role: 'user', content: 'hi' }]
		});
		// Tier 2: single message has all terms (pick most recent message index 2)
		writeConv('t2', {
			title: 'Frontend notes',
			updatedAt: 30,
			messages: [
				{ role: 'user', content: 'svelte runes early' },
				{ role: 'assistant', content: 'other' },
				{ role: 'assistant', content: 'latest svelte runes explanation' }
			]
		});
		// Tier 1: terms split across title + messages
		writeConv('t1', {
			title: 'Svelte discussion',
			updatedAt: 40,
			messages: [{ role: 'user', content: 'how do runes work?' }]
		});
		// Non-match: missing one term
		writeConv('no', {
			title: 'Svelte only',
			updatedAt: 50,
			messages: [{ role: 'user', content: 'nothing else' }]
		});

		const hits = await searchConversations({ query: 'svelte runes' });
		expect(hits.map((h) => h.id)).toEqual(['t4', 't3', 't2', 't1']);
		expect(hits[0].matchType).toBe('title');
		expect(hits[2].matchType).toBe('message');
		expect(hits[2].messageIndex).toBe(2);
		expect(hits[2].snippet).toContain('latest svelte runes explanation');
	});

	it('handles regex special characters (c++, $state, foo(bar)) without crashing', async () => {
		writeConv('special', {
			title: 'Compiler notes',
			messages: [{ role: 'user', content: 'Compare c++ templates with $state and foo(bar)' }]
		});
		const hits = await searchConversations({ query: 'c++ $state foo(bar)' });
		expect(hits).toHaveLength(1);
		expect(hits[0].id).toBe('special');
	});

	it('excludes tool messages and reasoning blocks from search', async () => {
		writeConv('hidden', {
			title: 'Chat',
			messages: [
				{ role: 'user', content: 'hello' },
				{ role: 'tool', name: 'web_search', content: 'secrettooltoken' },
				{ role: 'assistant', content: 'visible answer', reasoning: 'secretreasoningtoken' }
			]
		});
		expect(await searchConversations({ query: 'secrettooltoken' })).toEqual([]);
		expect(await searchConversations({ query: 'secretreasoningtoken' })).toEqual([]);
		expect(await searchConversations({ query: 'visible' })).toHaveLength(1);
	});

	it('filters by starred=true and refreshes mtimeMs cache on file update', async () => {
		writeConv('c1', {
			title: 'Alpha',
			starred: false,
			messages: [{ role: 'user', content: 'keyword' }]
		});
		writeConv('c2', {
			title: 'Beta',
			starred: true,
			messages: [{ role: 'user', content: 'keyword' }]
		});

		const starredHits = await searchConversations({ query: 'keyword', starred: true });
		expect(starredHits.map((h) => h.id)).toEqual(['c2']);

		// Modify c1 with a bumped mtime and verify cache re-parses it
		writeConv(
			'c1',
			{
				title: 'Alpha',
				starred: true,
				messages: [{ role: 'user', content: 'keyword updatedword' }]
			},
			5
		);
		const updatedHits = await searchConversations({ query: 'updatedword', starred: true });
		expect(updatedHits.map((h) => h.id)).toEqual(['c1']);
	});
});
