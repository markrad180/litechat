import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConversation, deleteConversation, updateConversation } from './conversations.js';
import {
	editDistanceBounded,
	invalidateSearchCache,
	makeSnippet,
	parseQuery,
	searchConversations
} from './search.js';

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

	it('ranks hits across title, message, and title+message tiers and enforces AND semantics', async () => {
		// Title startsWith full query
		writeConv('t4', {
			title: 'Svelte runes guide',
			updatedAt: 10,
			messages: [{ role: 'user', content: 'hi' }]
		});
		// All terms in title (not phrase/prefix)
		writeConv('t3', {
			title: 'Deep dive into runes with Svelte',
			updatedAt: 20,
			messages: [{ role: 'user', content: 'hi' }]
		});
		// Single message has all terms (pick most recent message index 2 on tie)
		writeConv('t2', {
			title: 'Frontend notes',
			updatedAt: 30,
			messages: [
				{ role: 'user', content: 'svelte runes early' },
				{ role: 'assistant', content: 'other' },
				{ role: 'assistant', content: 'latest svelte runes explanation' }
			]
		});
		// Title + single message combine to cover all terms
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

	it('enforces word boundaries so multi-word queries do not match mid-word substrings', async () => {
		writeConv('exact', {
			title: 'UI Tweaks',
			updatedAt: 10,
			messages: [{ role: 'user', content: 'How do I add a dark mode toggle?' }]
		});
		writeConv('model-noise', {
			title: 'Local LLM setup',
			updatedAt: 999999,
			messages: [{ role: 'user', content: 'Run the local model with a dark color scheme' }]
		});
		writeConv('remodel-noise', {
			title: 'Home ideas',
			updatedAt: 999999,
			messages: [{ role: 'user', content: 'Should we remodel the dark kitchen?' }]
		});
		writeConv('sidebar-noise', {
			title: 'Layout',
			updatedAt: 999999,
			messages: [{ role: 'user', content: 'Improve the search box inside the sidebar' }]
		});

		const darkHits = await searchConversations({ query: 'dark mode' });
		expect(darkHits.map((h) => h.id)).toEqual(['exact']);
		expect(darkHits[0].matchedPhrases).toEqual(['dark mode']);

		// "bar" must never match "sidebar"
		expect(await searchConversations({ query: 'search bar' })).toEqual([]);
	});

	it('eliminates far-apart cross-message scatter while allowing adjacent Q&A turn pairs', async () => {
		// Scattered across unrelated turns (neither word in title) -> must NOT match
		writeConv('scattered', {
			title: 'Random chat',
			updatedAt: 500,
			messages: [
				{ role: 'user', content: 'Let us configure nginx first.' },
				{ role: 'assistant', content: 'Sure, check /etc/nginx.' },
				{ role: 'user', content: 'Now let us cook dinner.' },
				{ role: 'assistant', content: 'Try roasting vegetables.' },
				{ role: 'user', content: 'Wait what does proxy_pass mean?' },
				{ role: 'assistant', content: 'It forwards requests upstream.' }
			]
		});
		// Adjacent user + assistant turn (with a hidden tool call between them!) -> SHOULD match
		writeConv('qa-pair', {
			title: 'Server help',
			updatedAt: 100,
			messages: [
				{ role: 'user', content: 'How do I configure nginx?' },
				{ role: 'tool', name: 'web_search', content: 'ignored tool output' },
				{ role: 'assistant', content: 'Add a proxy_pass directive inside your location block.' }
			]
		});

		const hits = await searchConversations({ query: 'nginx proxy_pass' });
		expect(hits.map((h) => h.id)).toEqual(['qa-pair']);
		expect(hits[0].matchType).toBe('message');
		expect(hits[0].snippet).toContain('proxy_pass');
	});

	it('ranks exact phrase above tight proximity above distant words regardless of recency', async () => {
		const farFiller = 'word '.repeat(80);
		writeConv('far', {
			title: 'Notes A',
			updatedAt: 9000,
			messages: [{ role: 'assistant', content: `Mentioning dark early. ${farFiller} And mode way later.` }]
		});
		writeConv('close', {
			title: 'Notes B',
			updatedAt: 5000,
			messages: [{ role: 'assistant', content: 'Toggle the mode between light and dark easily.' }]
		});
		writeConv('phrase', {
			title: 'Notes C',
			updatedAt: 1000,
			messages: [{ role: 'assistant', content: 'Enable dark mode in system preferences.' }]
		});

		const hits = await searchConversations({ query: 'dark mode' });
		expect(hits.map((h) => h.id)).toEqual(['phrase', 'close', 'far']);
	});

	it('supports strict quoted phrases, smart quotes, mixed queries, and unclosed quotes while typing', async () => {
		writeConv('exact-phrase', {
			title: 'Theme guide',
			updatedAt: 10,
			messages: [{ role: 'assistant', content: 'Use dark mode with Tailwind utility classes.' }]
		});
		writeConv('hyphen-phrase', {
			title: 'CSS tips',
			updatedAt: 15,
			messages: [{ role: 'assistant', content: 'Add dark-mode support using Tailwind.' }]
		});
		writeConv('non-adjacent', {
			title: 'Theme notes',
			updatedAt: 50,
			messages: [{ role: 'assistant', content: 'Switch the mode to dark when using Tailwind.' }]
		});
		writeConv('plural-only', {
			title: 'Modes',
			updatedAt: 60,
			messages: [{ role: 'assistant', content: 'There are multiple modes available.' }]
		});

		// Strict closed quoted phrase excludes non-adjacent order
		const strict = await searchConversations({ query: '"dark mode"' });
		expect(strict.map((h) => h.id).sort()).toEqual(['exact-phrase', 'hyphen-phrase']);

		// Curly / smart quotes behave identically
		const curly = await searchConversations({ query: '“dark mode” tailwind' });
		expect(curly.map((h) => h.id).sort()).toEqual(['exact-phrase', 'hyphen-phrase']);

		// Unclosed quote mid-typing allows prefix on trailing word
		const typing = await searchConversations({ query: '"dark mod' });
		expect(typing.map((h) => h.id).sort()).toEqual(['exact-phrase', 'hyphen-phrase']);
		expect(typing[0].prefixTerms).toContain('mod');

		// Single-word quoted phrase is strictly exact (does not match plural "modes")
		const exactSingle = await searchConversations({ query: '"mode"' });
		expect(exactSingle.map((h) => h.id)).not.toContain('plural-only');
		expect(exactSingle.map((h) => h.id)).toContain('exact-phrase');

		// Closed quote with typo stays strict (no fuzzy rescue inside quotes)
		expect(await searchConversations({ query: '"drak mode"' })).toEqual([]);
	});

	it('handles live type-ahead prefixes without breaking multi-word precision', async () => {
		writeConv('runes', {
			title: 'Svelte runes guide',
			updatedAt: 10,
			messages: [{ role: 'user', content: 'Explain runes' }]
		});
		writeConv('components', {
			title: 'Frontend',
			updatedAt: 20,
			messages: [{ role: 'user', content: 'Building reusable components in Svelte' }]
		});
		writeConv('run', {
			title: 'CLI',
			updatedAt: 30,
			messages: [{ role: 'user', content: 'How to run Svelte locally' }]
		});

		// Typing `svelte run` catches both exact `run` and contiguous phrase prefix `svelte runes`
		const mid = await searchConversations({ query: 'svelte run' });
		expect(mid.map((h) => h.id)).toContain('run');
		expect(mid.map((h) => h.id)).toContain('runes');

		// Typing `svelte comp` (0 exact hits for `comp`) falls through to last-word prefix
		const comp = await searchConversations({ query: 'svelte comp' });
		expect(comp.map((h) => h.id)).toEqual(['components']);

		// Trailing space signals completed word -> `svelte run ` does NOT prefix-match `runes`
		const completed = await searchConversations({ query: 'svelte run ' });
		expect(completed.map((h) => h.id)).toEqual(['run']);
	});

	it('handles user errors: typos, diacritics, punctuation, plurals, compounds, and filler stopwords', async () => {
		writeConv('svelte-runes', {
			title: 'Svelte 5',
			messages: [{ role: 'assistant', content: 'Svelte runes replace reactive labels cleanly.' }]
		});
		writeConv('svelte-rules', {
			title: 'Linting',
			messages: [{ role: 'assistant', content: 'Svelte rules for ESLint.' }]
		});
		writeConv('k8s', {
			title: 'Infra',
			messages: [{ role: 'assistant', content: 'Deploy pods on Kubernetes clusters.' }]
		});
		writeConv('cafe', {
			title: 'Coffee',
			messages: [{ role: 'assistant', content: 'Best Café Latté recipe in town.' }]
		});
		writeConv('sveltekit', {
			title: 'Framework',
			messages: [{ role: 'assistant', content: 'Routing in SvelteKit is file-based.' }]
		});
		writeConv('dark-mode', {
			title: 'Appearance',
			messages: [{ role: 'assistant', content: 'Enable dark mode in settings.' }]
		});
		writeConv('car', {
			title: 'Vehicles',
			messages: [{ role: 'assistant', content: 'Fast red car on the highway.' }]
		});

		// 1. Typo rescue (transposition): targets ONLY the missing typo term, not `svelte rules`
		const typo = await searchConversations({ query: 'svlete runes' });
		expect(typo.map((h) => h.id)).toEqual(['svelte-runes']);
		expect(typo[0].fuzzy).toBe(true);
		expect(typo[0].matchedTerms).toContain('svelte');

		// 2. Long-word 2-edit typo
		const longTypo = await searchConversations({ query: 'kubrnetse' });
		expect(longTypo.map((h) => h.id)).toEqual(['k8s']);
		expect(longTypo[0].fuzzy).toBe(true);

		// 3. Short 3-char word never fuzzy-matches unrelated words
		expect(await searchConversations({ query: 'cat' })).toEqual([]);

		// 4. Diacritics fold seamlessly
		const diacritic = await searchConversations({ query: 'cafe latte' });
		expect(diacritic.map((h) => h.id)).toEqual(['cafe']);

		// 5. Trailing punctuation stripped cleanly
		const punct = await searchConversations({ query: 'svelte, runes?' });
		expect(punct.map((h) => h.id)).toEqual(['svelte-runes']);

		// 6. Safe singular/plural matching
		const plural = await searchConversations({ query: 'svelte rune' });
		expect(plural.map((h) => h.id)).toEqual(['svelte-runes']);

		// 7. Compound join (`svelte kit` -> `SvelteKit`) and hyphen split (`dark-mode` -> `dark mode`)
		const compound = await searchConversations({ query: 'svelte kit' });
		expect(compound.map((h) => h.id)).toEqual(['sveltekit']);
		const hyphen = await searchConversations({ query: 'dark-mode' });
		expect(hyphen.map((h) => h.id)).toEqual(['dark-mode']);

		// 8. Stopword relaxation for natural-language queries
		const nl = await searchConversations({ query: 'how to enable dark mode' });
		expect(nl.map((h) => h.id)).toEqual(['dark-mode']);
		expect(nl[0].fuzzy).toBe(true);

		// 9. Empty / stray quotes / punctuation-only queries return [] cleanly
		expect(await searchConversations({ query: '""' })).toEqual([]);
		expect(await searchConversations({ query: '   "   "  ' })).toEqual([]);
		expect(await searchConversations({ query: '???' })).toEqual([]);
	});

	it('handles regex special characters and symbol prefixes (c++, $state, foo(bar)) without crashing', async () => {
		writeConv('special', {
			title: 'Compiler notes',
			messages: [{ role: 'user', content: 'Compare c++ templates with $state(0) and foo(bar)' }]
		});
		const hits = await searchConversations({ query: 'c++ $state foo(bar)' });
		expect(hits).toHaveLength(1);
		expect(hits[0].id).toBe('special');

		// Partial symbol prefix typing works too
		const partial = await searchConversations({ query: '$sta' });
		expect(partial.map((h) => h.id)).toEqual(['special']);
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

	it('centers snippets on the phrase or densest multi-term cluster instead of an isolated early word', () => {
		const filler = 'This is unrelated introductory background text. '.repeat(8);
		const body = `We first mention dark briefly here. ${filler} Later we configure dark mode cleanly in the theme file.`;
		const snippet = makeSnippet(body, ['dark', 'mode'], 120, { phrases: ['dark mode'] });
		expect(snippet).toContain('dark mode');
		expect(snippet).not.toContain('mention dark briefly');

		// Even without an exact phrase, cluster window centers where both terms co-occur
		const bodyCluster = `Start with dark alone. ${filler} Then toggle mode and dark together right here.`;
		const clusterSnippet = makeSnippet(bodyCluster, ['dark', 'mode'], 120);
		expect(clusterSnippet).toContain('mode');
		expect(clusterSnippet).toContain('dark');
		expect(clusterSnippet).not.toContain('Start with dark alone');
	});

	it('filters by starred=true, refreshes mtimeMs cache, and reflects write-through mutations immediately', async () => {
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

		// Modify c1 directly on disk with a bumped mtime and verify cache re-parses it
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

		// Write-through via conversations.ts create/update/delete
		const created = await createConversation({ title: 'Live write-through' });
		await updateConversation(created.id, {
			messages: [{ role: 'user', content: 'ephemeral_canary_token ready' }]
		});
		const liveHits = await searchConversations({ query: 'ephemeral_canary_token' });
		expect(liveHits.map((h) => h.id)).toEqual([created.id]);

		await deleteConversation(created.id);
		expect(await searchConversations({ query: 'ephemeral_canary_token' })).toEqual([]);
	});

	it('stays fast across hundreds of multi-message conversations', async () => {
		for (let i = 0; i < 250; i++) {
			writeConv(`perf-${i}`, {
				title: i === 123 ? 'Database Migration Guide' : `General conversation number ${i}`,
				updatedAt: 1000 + i,
				messages: [
					{ role: 'user', content: `Question ${i} about software architecture and performance tuning.` },
					{
						role: 'assistant',
						content:
							i === 123
								? 'Use zero-downtime postgres migration scripts with transactional DDL.'
								: 'Here is a detailed response covering caching, indexing, and system design patterns.'
					}
				]
			});
		}

		// Warm cache once
		const warmHits = await searchConversations({ query: 'postgres migration' });
		expect(warmHits.map((h) => h.id)).toEqual(['perf-123']);

		// Subsequent warm searches should run in well under 25ms
		const start = performance.now();
		for (let r = 0; r < 10; r++) {
			const res = await searchConversations({ query: 'postgres migration' });
			expect(res).toHaveLength(1);
		}
		const avgMs = (performance.now() - start) / 10;
		expect(avgMs).toBeLessThan(25);
	});

	it('matches compound suffixes (burger -> cheeseburger) ranked below exact hits while keeping short words clean', async () => {
		writeConv('exact-burger', {
			title: 'Grill ideas',
			updatedAt: 100,
			messages: [{ role: 'user', content: 'How to season a classic burger patty' }]
		});
		writeConv('cheeseburger', {
			title: 'Cheeseburger recipe',
			updatedAt: 500,
			messages: [{ role: 'user', content: 'Best melted cheddar cheeseburgers ever' }]
		});
		writeConv('noise-short', {
			title: 'Short words',
			updatedAt: 900,
			messages: [{ role: 'user', content: 'Check the flight status and import sport gear' }]
		});
		writeConv('compound-light', {
			title: 'Camping',
			updatedAt: 200,
			messages: [{ role: 'user', content: 'Pack a bright flashlight for the trail' }]
		});

		const burgerHits = await searchConversations({ query: 'burger' });
		expect(burgerHits.map((h) => h.id)).toEqual(['exact-burger', 'cheeseburger']);
		expect(burgerHits[0].broad).toBeUndefined();
		expect(burgerHits[1].broad).toBe(true);
		expect(burgerHits[1].matchedTerms).toContain('cheeseburger');

		// Quoted "burger" stays strictly exact and excludes cheeseburger
		const quoted = await searchConversations({ query: '"burger"' });
		expect(quoted.map((h) => h.id)).toEqual(['exact-burger']);

		// 1-letter / 2-letter short prefixes do not trigger false suffix hits (`flight` != `light`, `sport`/`import` != `port`)
		const lightHits = await searchConversations({ query: 'light' });
		expect(lightHits.map((h) => h.id)).toEqual(['compound-light']);
		expect(await searchConversations({ query: 'port' })).toEqual([]);
	});

	it('splits camelCase/PascalCase tokens and handles light verb inflections', async () => {
		writeConv('camel', {
			title: 'Code review',
			messages: [{ role: 'assistant', content: 'Refactor searchHighlight and getUserById helpers.' }]
		});
		writeConv('bake', {
			title: 'Kitchen',
			messages: [{ role: 'user', content: 'Tips for baking sourdough bread cleanly' }]
		});
		writeConv('migrate', {
			title: 'Database',
			messages: [{ role: 'assistant', content: 'We migrated the schema yesterday.' }]
		});

		const camelHits = await searchConversations({ query: 'highlight' });
		expect(camelHits.map((h) => h.id)).toEqual(['camel']);
		expect(camelHits[0].matchedTerms).toContain('searchhighlight');

		const userHits = await searchConversations({ query: 'user' });
		expect(userHits.map((h) => h.id)).toEqual(['camel']);

		// Quoted stays exact
		expect(await searchConversations({ query: '"highlight"' })).toEqual([]);

		// Inflections work both directions
		expect((await searchConversations({ query: 'bake bread' })).map((h) => h.id)).toEqual(['bake']);
		expect((await searchConversations({ query: 'migrate schema' })).map((h) => h.id)).toEqual(['migrate']);
	});

	it('indexes attachment filenames and folder names and supports search filter operators', async () => {
		writeFileSync(
			process.env.LITECHAT_FOLDERS!,
			JSON.stringify({
				folders: [
					{ id: 'f-work', name: 'Work', parentId: null, createdAt: 1, updatedAt: 1 },
					{ id: 'f-q4', name: 'Q4', parentId: 'f-work', createdAt: 1, updatedAt: 1 },
					{ id: 'f-recipes', name: 'Recipes', parentId: null, createdAt: 1, updatedAt: 1 }
				]
			})
		);

		writeConv('c-att', {
			title: 'Quarterly review',
			folderId: 'f-q4',
			updatedAt: 300,
			attachments: [
				{ id: 'a1', name: 'q4-budget.xlsx', size: 100, mime: 'application/vnd.ms-excel', isImage: false, state: 'ready', createdAt: 1 }
			],
			messages: [
				{ role: 'user', content: 'Please summarize this spreadsheet.' },
				{ role: 'assistant', content: 'Revenue grew 14% year over year.' }
			]
		});
		writeConv('c-img', {
			title: 'Dinner photo',
			folderId: 'f-recipes',
			updatedAt: 200,
			attachments: [
				{ id: 'a2', name: 'smash-burger.png', size: 100, mime: 'image/png', isImage: true, state: 'ready', createdAt: 1 }
			],
			messages: [
				{ role: 'user', content: 'How do I make a great tangy sauce?' },
				{ role: 'assistant', content: 'Mix mayo, pickles, and smoked paprika.' }
			]
		});
		writeConv('c-unfiled', {
			title: 'Revenue ideas',
			folderId: null,
			updatedAt: 100,
			messages: [{ role: 'user', content: 'Just brainstorming.' }]
		});

		// Attachment filename search
		const attHits = await searchConversations({ query: 'budget' });
		expect(attHits.map((h) => h.id)).toEqual(['c-att']);
		expect(attHits[0].matchedAttachment).toBe('q4-budget.xlsx');

		// Folder name search + folder + message combination
		const folderHits = await searchConversations({ query: 'recipes sauce' });
		expect(folderHits.map((h) => h.id)).toEqual(['c-img']);

		// Filter-only queries (no free text)
		expect((await searchConversations({ query: 'has:file' })).map((h) => h.id)).toEqual(['c-att']);
		expect((await searchConversations({ query: 'has:image' })).map((h) => h.id)).toEqual(['c-img']);
		expect((await searchConversations({ query: 'has:attachment' })).map((h) => h.id)).toEqual(['c-att', 'c-img']);
		expect((await searchConversations({ query: 'folder:Work' })).map((h) => h.id)).toEqual(['c-att']);
		expect((await searchConversations({ query: 'folder:unfiled' })).map((h) => h.id)).toEqual(['c-unfiled']);

		// Role filter (`from:`) and scope filter (`in:title`)
		expect((await searchConversations({ query: 'from:assistant revenue' })).map((h) => h.id)).toEqual(['c-att']);
		expect((await searchConversations({ query: 'from:user revenue' })).map((h) => h.id)).toEqual([]);
		expect((await searchConversations({ query: 'in:title revenue' })).map((h) => h.id)).toEqual(['c-unfiled']);
	});

	it('returns all matchingMessageIndices and matchCount for multi-match chats and unions matched variants', async () => {
		writeConv('multi', {
			title: 'Food chat',
			messages: [
				{ role: 'user', content: 'First mention of burger here.' },
				{ role: 'assistant', content: 'Unrelated filler reply.' },
				{ role: 'user', content: 'Second mention of burgers too.' },
				{ role: 'assistant', content: 'Another unrelated reply.' },
				{ role: 'assistant', content: 'Third mention with a melted cheeseburger.' }
			]
		});

		const hits = await searchConversations({ query: 'burger' });
		expect(hits).toHaveLength(1);
		expect(hits[0].matchingMessageIndices).toEqual([0, 2, 4]);
		expect(hits[0].matchCount).toBe(3);
		expect(hits[0].matchedTerms).toContain('burger');
		expect(hits[0].matchedTerms).toContain('burgers');
		expect(hits[0].matchedTerms).toContain('cheeseburger');
	});
});

describe('parseQuery and editDistanceBounded helpers', () => {
	it('parses mixed quotes, unclosed quotes, trailing spaces, and punctuation', () => {
		const mixed = parseQuery('“dark mode” svelte,');
		expect(mixed.phrases).toHaveLength(1);
		expect(mixed.phrases[0].raw).toBe('dark mode');
		expect(mixed.phrases[0].closed).toBe(true);
		expect(mixed.terms.map((t) => t.raw)).toEqual(['svelte']);

		const unclosed = parseQuery('"dark mod');
		expect(unclosed.phrases[0].closed).toBe(false);
		expect(unclosed.phrases[0].allowLastPrefix).toBe(true);

		const trailing = parseQuery('dark mode ');
		expect(trailing.hasTrailingSpace).toBe(true);
		expect(trailing.terms.every((t) => !t.allowPrefix)).toBe(true);
	});

	it('treats adjacent transpositions as edit distance 1 and aborts beyond maxDist', () => {
		expect(editDistanceBounded('svlete', 'svelte', 1)).toBe(1);
		expect(editDistanceBounded('recpie', 'recipe', 1)).toBe(1);
		expect(editDistanceBounded('abcdef', 'zzzzzz', 1)).toBeGreaterThan(1);
	});
});
