import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Conversation, Folder, SearchHit } from '#lib/types.js';
import { folderBreadcrumb } from '#lib/folder-tree.js';
import {
	buildPhraseRegex,
	buildTermRegex,
	foldText,
	foldWithMap,
	mapFoldedRange
} from '#lib/search-highlight.js';
import { onConversationChange, type ConversationChangeEvent } from './conversations.js';
import { listFolders } from './folders.js';
import { getConversationsDir, getFoldersPath, onStorageSwitch } from './storage.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface IndexedMessage {
	index: number;
	role: 'user' | 'assistant';
	text: string;
	folded: string;
	tokenCount: number;
	termFreqs: Map<string, number>;
}

interface IndexedConv {
	mtimeMs: number;
	id: string;
	title: string;
	titleFolded: string;
	titleTokenCount: number;
	titleTermFreqs: Map<string, number>;
	updatedAt: number;
	folderId: string | null;
	pinned: boolean;
	starred: boolean;
	messages: IndexedMessage[];
	allTokens: Set<string>;
}

export interface QueryToken {
	raw: string;
	isSymbol: boolean;
	allowPrefix: boolean;
}

export interface PhraseClause {
	raw: string;
	tokens: QueryToken[];
	closed: boolean;
	allowLastPrefix: boolean;
}

export interface ParsedQuery {
	normalized: string;
	hasTrailingSpace: boolean;
	phrases: PhraseClause[];
	terms: QueryToken[];
	autoPhraseTokens: QueryToken[];
}

interface ExpandedTerm {
	queryRaw: string;
	isSymbol: boolean;
	allowPrefix: boolean;
	/** matched vocab token -> match quality (1.0 exact, 0.92 plural, 0.4..0.75 prefix, 0.35..0.55 fuzzy) */
	variants: Map<string, number>;
	/** tokens in `variants` that matched via prefix (for boundary-aware client highlighting) */
	prefixTokens: Set<string>;
	/** conversation IDs containing at least one variant (or regex scan for rare unindexed symbols) */
	convIds: Set<string>;
	/** regex fallback when an unindexed symbol term wasn't tokenized as a standalone token */
	fallbackRegex?: RegExp;
	idf: number;
}

interface CompiledPhrase {
	clause: PhraseClause;
	regex: RegExp;
	/** posting-index tokens required for fast candidate filtering */
	filterTokens: QueryToken[];
}

interface FieldMatchInfo {
	matchedTerms: Set<string>;
	prefixTerms: Set<string>;
	matchedPhrases: Set<string>;
	bm25: number;
	avgQuality: number;
}

interface CandidateScore {
	score: number;
	hit: SearchHit;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WORD_TOKEN_RE = /[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu;
const SYMBOL_PREFIX_RE = /[$@#][\p{L}\p{N}_]+/gu;
const SYMBOL_SUFFIX_RE = /[\p{L}\p{N}]+[+#]+/gu;
const PURE_WORD_RE = /^[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*$/u;
const HAS_NON_WORD_RE = /[^\p{L}\p{N}]/u;
const HAS_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

// Small libraries (<= 100 chats) stat every file on sync (~<1ms) so even direct
// out-of-band file edits show up instantly. Larger libraries avoid per-keystroke
// stat storms by checking the directory's own mtimeMs + a short TTL.
const SYNC_THROTTLE_THRESHOLD = 100;
const SYNC_TTL_MS = 3000;
const MAX_PREFIX_EXPANSIONS = 40;
const MAX_FUZZY_EXPANSIONS = 12;

const STOPWORDS = new Set([
	'a',
	'an',
	'and',
	'are',
	'as',
	'at',
	'be',
	'been',
	'by',
	'can',
	'did',
	'do',
	'does',
	'for',
	'from',
	'how',
	'i',
	'in',
	'is',
	'it',
	'my',
	'of',
	'on',
	'or',
	'that',
	'the',
	'this',
	'to',
	'was',
	'were',
	'what',
	'when',
	'where',
	'why',
	'with',
	'you'
]);

// ---------------------------------------------------------------------------
// In-Memory Cache & Inverted Index
// ---------------------------------------------------------------------------

const cache = new Map<string, IndexedConv>();
const postings = new Map<string, Set<string>>();

let cacheDir = '';
let cacheInitialized = false;
let lastSyncAt = 0;
let lastDirMtimeMs = -1;
let syncInFlight: Promise<void> | null = null;

let vocabDirty = true;
let sortedVocab: string[] = [];
let vocabByLen = new Map<number, string[]>();

let totalMsgCount = 0;
let totalMsgTokens = 0;

// Cached folders.json lookup by mtimeMs
let cachedFoldersPath = '';
let cachedFoldersMtimeMs = -1;
let cachedFolderById = new Map<string, Folder>();

export function invalidateSearchCache(): void {
	cache.clear();
	postings.clear();
	cacheDir = '';
	cacheInitialized = false;
	lastSyncAt = 0;
	lastDirMtimeMs = -1;
	vocabDirty = true;
	sortedVocab = [];
	vocabByLen.clear();
	totalMsgCount = 0;
	totalMsgTokens = 0;
	cachedFoldersPath = '';
	cachedFoldersMtimeMs = -1;
	cachedFolderById = new Map();
}

onStorageSwitch(invalidateSearchCache);

// ---------------------------------------------------------------------------
// Tokenization & Indexing
// ---------------------------------------------------------------------------

function cleanSymbolToken(raw: string): string {
	let s = raw.replace(/^["']+/, '').replace(/[.,;:!?]+$/, '').replace(/["']+$/, '');
	// Strip outer balanced wrappers like `(c++)` or `[foo]` without breaking `foo(bar)`
	while (s.length >= 2) {
		const first = s[0];
		const last = s[s.length - 1];
		if ((first === '(' && last === ')') || (first === '[' && last === ']') || (first === '{' && last === '}')) {
			s = s.slice(1, -1);
		} else {
			break;
		}
	}
	s = s.replace(/[.,;:!?]+$/, '');
	return s;
}

function addToken(freqs: Map<string, number>, tok: string): void {
	if (!tok) return;
	freqs.set(tok, (freqs.get(tok) ?? 0) + 1);
}

function tokenizeField(folded: string): { termFreqs: Map<string, number>; tokenCount: number } {
	const termFreqs = new Map<string, number>();
	let tokenCount = 0;

	// 1. Word tokens (Unicode letters/digits + internal apostrophes)
	WORD_TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = WORD_TOKEN_RE.exec(folded)) !== null) {
		const w = m[0];
		tokenCount++;
		if (w.includes("'")) {
			if (w.endsWith("'s") && w.length > 2) {
				addToken(termFreqs, w.slice(0, -2));
				addToken(termFreqs, w);
			} else {
				addToken(termFreqs, w);
				const stripped = w.replace(/'/g, '');
				if (stripped && stripped !== w) addToken(termFreqs, stripped);
			}
		} else {
			addToken(termFreqs, w);
		}
	}

	// 2. Symbol/code tokens (c++, $state, foo(bar), quantum_pineapple_42, real-time, v0.5.0)
	for (const piece of folded.split(/\s+/)) {
		if (!piece || !HAS_NON_WORD_RE.test(piece)) continue;
		const cleaned = cleanSymbolToken(piece);
		if (cleaned.length >= 2 && HAS_NON_WORD_RE.test(cleaned) && !PURE_WORD_RE.test(cleaned)) {
			addToken(termFreqs, cleaned);
		}
	}

	// 3. Symbol-prefixed ($state in $state(0), @scope) & symbol-suffixed (c++, c#) tokens
	SYMBOL_PREFIX_RE.lastIndex = 0;
	while ((m = SYMBOL_PREFIX_RE.exec(folded)) !== null) {
		if (!termFreqs.has(m[0])) addToken(termFreqs, m[0]);
	}
	SYMBOL_SUFFIX_RE.lastIndex = 0;
	while ((m = SYMBOL_SUFFIX_RE.exec(folded)) !== null) {
		if (!termFreqs.has(m[0])) addToken(termFreqs, m[0]);
	}

	return { termFreqs, tokenCount };
}

function removeIndexedConv(id: string): void {
	const existing = cache.get(id);
	if (!existing) return;
	for (const tok of existing.allTokens) {
		const set = postings.get(tok);
		if (!set) continue;
		set.delete(id);
		if (set.size === 0) {
			postings.delete(tok);
			vocabDirty = true;
		}
	}
	for (const msg of existing.messages) {
		totalMsgCount--;
		totalMsgTokens -= msg.tokenCount;
	}
	cache.delete(id);
}

function upsertIndexedConv(conv: Conversation, mtimeMs: number): void {
	if (!conv || typeof conv.id !== 'string' || !Array.isArray(conv.messages) || conv.messages.length === 0) {
		if (typeof conv?.id === 'string') removeIndexedConv(conv.id);
		return;
	}

	// Remove previous postings if updating an existing entry
	if (cache.has(conv.id)) {
		removeIndexedConv(conv.id);
	}

	const title = typeof conv.title === 'string' ? conv.title : 'New chat';
	const titleFolded = foldText(title);
	const titleToks = tokenizeField(titleFolded);
	const allTokens = new Set<string>(titleToks.termFreqs.keys());

	const messages: IndexedMessage[] = [];
	for (let i = 0; i < conv.messages.length; i++) {
		const msg = conv.messages[i];
		if ((msg.role === 'user' || msg.role === 'assistant') && typeof msg.content === 'string' && msg.content) {
			const folded = foldText(msg.content);
			const toks = tokenizeField(folded);
			for (const k of toks.termFreqs.keys()) allTokens.add(k);
			messages.push({
				index: i,
				role: msg.role,
				text: msg.content,
				folded,
				tokenCount: toks.tokenCount,
				termFreqs: toks.termFreqs
			});
			totalMsgCount++;
			totalMsgTokens += toks.tokenCount;
		}
	}

	const entry: IndexedConv = {
		mtimeMs,
		id: conv.id,
		title,
		titleFolded,
		titleTokenCount: titleToks.tokenCount,
		titleTermFreqs: titleToks.termFreqs,
		updatedAt: typeof conv.updatedAt === 'number' ? conv.updatedAt : 0,
		folderId: conv.folderId ?? null,
		pinned: Boolean(conv.pinned),
		starred: Boolean(conv.starred),
		messages,
		allTokens
	};

	cache.set(conv.id, entry);
	for (const tok of allTokens) {
		let set = postings.get(tok);
		if (!set) {
			set = new Set<string>();
			postings.set(tok, set);
			vocabDirty = true;
		}
		set.add(conv.id);
	}
}

onConversationChange((ev: ConversationChangeEvent) => {
	if (!cacheInitialized || getConversationsDir() !== cacheDir) return;
	if (ev.type === 'delete') {
		removeIndexedConv(ev.id);
	} else {
		upsertIndexedConv(ev.conv, ev.mtimeMs ?? Date.now());
	}
});

// ---------------------------------------------------------------------------
// Cache & Folder Sync
// ---------------------------------------------------------------------------

async function getFolderMap(): Promise<Map<string, Folder>> {
	const file = getFoldersPath();
	try {
		const st = await fs.stat(file);
		if (cachedFoldersPath === file && cachedFoldersMtimeMs === st.mtimeMs) {
			return cachedFolderById;
		}
		const folders = await listFolders();
		cachedFoldersPath = file;
		cachedFoldersMtimeMs = st.mtimeMs;
		cachedFolderById = new Map(folders.map((f) => [f.id, f]));
		return cachedFolderById;
	} catch {
		cachedFoldersPath = file;
		cachedFoldersMtimeMs = -1;
		cachedFolderById = new Map();
		return cachedFolderById;
	}
}

async function runSyncCache(): Promise<void> {
	const dir = getConversationsDir();
	if (dir !== cacheDir) {
		invalidateSearchCache();
		cacheDir = dir;
	}

	let dirMtimeMs = -1;
	try {
		dirMtimeMs = (await fs.stat(dir)).mtimeMs;
	} catch {
		invalidateSearchCache();
		cacheDir = dir;
		return;
	}

	// For large collections, skip per-file stat storm during rapid typing if the
	// directory hasn't changed and we synced within the TTL.
	const now = Date.now();
	if (
		cacheInitialized &&
		cache.size > SYNC_THROTTLE_THRESHOLD &&
		dirMtimeMs === lastDirMtimeMs &&
		now - lastSyncAt < SYNC_TTL_MS
	) {
		return;
	}

	let files: string[];
	try {
		files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json') && !f.includes('.tmp-'));
	} catch {
		invalidateSearchCache();
		cacheDir = dir;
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
					removeIndexedConv(idGuess);
					return;
				}
				upsertIndexedConv(conv, st.mtimeMs);
				presentIds.add(conv.id);
			} catch {
				// skip unreadable/corrupt file
			}
		})
	);

	for (const id of [...cache.keys()]) {
		if (!presentIds.has(id)) removeIndexedConv(id);
	}

	cacheInitialized = true;
	lastSyncAt = Date.now();
	lastDirMtimeMs = dirMtimeMs;
}

async function syncCache(): Promise<void> {
	if (!syncInFlight) {
		syncInFlight = runSyncCache().finally(() => {
			syncInFlight = null;
		});
	}
	await syncInFlight;
}

// ---------------------------------------------------------------------------
// Query Parsing (Automatic + Quoted Phrases + User-Error Resilience)
// ---------------------------------------------------------------------------

function classifyPiece(piece: string, insideQuote: boolean): QueryToken[] {
	if (!piece) return [];

	// If inside quotes, keep hyphen/slash parts split so phrase regex (`[\s\-_/]+`)
	// matches both "real-time" and "real time", while preserving code tokens like `c++`.
	if (insideQuote && /^[\p{L}\p{N}'\-_/]+$/u.test(piece) && /[\-_/]/.test(piece)) {
		const parts = piece.split(/[\-_/]+/).filter(Boolean);
		if (parts.length > 1) {
			return parts.flatMap((p) => classifyPiece(p, true));
		}
	}

	// Strip outer sentence punctuation (e.g. `hello,` -> `hello`, `mode?` -> `mode`)
	const cleaned = cleanSymbolToken(piece);
	if (!cleaned) return [];

	if (PURE_WORD_RE.test(cleaned)) {
		let word = cleaned;
		if (!insideQuote && word.endsWith("'s") && word.length > 2) {
			word = word.slice(0, -2);
		}
		return [{ raw: word, isSymbol: false, allowPrefix: false }];
	}

	// Pure punctuation with no letters/digits/code symbols (e.g. "???", "---")
	if (!HAS_WORD_CHAR_RE.test(cleaned) && !/[$@#+*/\\]/.test(cleaned)) {
		return [];
	}

	return [{ raw: cleaned, isSymbol: true, allowPrefix: false }];
}

export function parseQuery(rawQuery: string): ParsedQuery {
	const hasTrailingSpace = /\s$/.test(rawQuery);
	const folded = foldText(rawQuery).trim();
	if (!folded) {
		return { normalized: '', hasTrailingSpace, phrases: [], terms: [], autoPhraseTokens: [] };
	}

	const phrases: PhraseClause[] = [];
	const orderedUnquoted: QueryToken[] = [];
	let endsWithUnquotedToken = false;

	let i = 0;
	while (i < folded.length) {
		// Skip whitespace
		while (i < folded.length && /\s/.test(folded[i])) i++;
		if (i >= folded.length) break;

		if (folded[i] === '"') {
			i++; // consume opening quote
			const closeIdx = folded.indexOf('"', i);
			const closed = closeIdx !== -1;
			const body = (closed ? folded.slice(i, closeIdx) : folded.slice(i)).trim();
			i = closed ? closeIdx + 1 : folded.length;

			if (!body) continue;
			const tokens: QueryToken[] = [];
			for (const piece of body.split(/\s+/)) {
				tokens.push(...classifyPiece(piece, true));
			}
			if (tokens.length === 0) continue;

			const lastTok = tokens[tokens.length - 1];
			const allowLastPrefix = !closed && !hasTrailingSpace && !lastTok.isSymbol;
			if (allowLastPrefix) lastTok.allowPrefix = true;

			phrases.push({
				raw: tokens.map((t) => t.raw).join(' '),
				tokens,
				closed,
				allowLastPrefix
			});
			endsWithUnquotedToken = false;
		} else {
			let end = i;
			while (end < folded.length && !/\s/.test(folded[end]) && folded[end] !== '"') end++;
			const piece = folded.slice(i, end);
			i = end;
			const toks = classifyPiece(piece, false);
			if (toks.length > 0) {
				orderedUnquoted.push(...toks);
				endsWithUnquotedToken = true;
			}
		}
	}

	// Mark trailing unquoted token for type-ahead prefix support (words + symbol prefixes like `$sta` / `quantum_pine`)
	if (endsWithUnquotedToken && !hasTrailingSpace && orderedUnquoted.length > 0) {
		const last = orderedUnquoted[orderedUnquoted.length - 1];
		last.allowPrefix = true;
	}

	// Deduplicate unquoted terms while preserving allowPrefix on the trailing term
	const dedupMap = new Map<string, QueryToken>();
	for (const tok of orderedUnquoted) {
		const existing = dedupMap.get(tok.raw);
		if (existing) {
			if (tok.allowPrefix) existing.allowPrefix = true;
		} else {
			dedupMap.set(tok.raw, { ...tok });
		}
	}
	const terms = [...dedupMap.values()];

	const autoPhraseTokens = phrases.length === 0 && orderedUnquoted.length >= 2 ? orderedUnquoted : [];

	const normalizedParts: string[] = [];
	for (const p of phrases) normalizedParts.push(p.raw);
	for (const t of orderedUnquoted) normalizedParts.push(t.raw);

	return {
		normalized: normalizedParts.join(' '),
		hasTrailingSpace,
		phrases,
		terms,
		autoPhraseTokens
	};
}

// ---------------------------------------------------------------------------
// Vocabulary Lookup, Safe Plurals, Prefix & Damerau-Levenshtein Fuzzy
// ---------------------------------------------------------------------------

function ensureVocab(): void {
	if (!vocabDirty) return;
	sortedVocab = [...postings.keys()].sort();
	vocabByLen.clear();
	for (const tok of sortedVocab) {
		const arr = vocabByLen.get(tok.length);
		if (arr) arr.push(tok);
		else vocabByLen.set(tok.length, [tok]);
	}
	vocabDirty = false;
}

function getSafePlurals(word: string): string[] {
	if (word.length < 3) return [];
	const out: string[] = [];
	// Singular -> Plural
	out.push(`${word}s`);
	if (/(?:s|x|z|ch|sh)$/.test(word)) {
		out.push(`${word}es`);
	}
	if (word.length >= 4 && /[^aeiou]y$/.test(word)) {
		out.push(`${word.slice(0, -1)}ies`);
	}
	// Plural -> Singular
	if (word.length >= 4 && word.endsWith('ies')) {
		out.push(`${word.slice(0, -3)}y`);
	}
	if (word.length >= 5 && /(?:ses|xes|zes|ches|shes)$/.test(word)) {
		out.push(word.slice(0, -2));
	}
	if (
		word.length >= 4 &&
		word.endsWith('s') &&
		!word.endsWith('ss') &&
		!word.endsWith('us') &&
		!word.endsWith('is')
	) {
		out.push(word.slice(0, -1));
	}
	return out;
}

function findPrefixTokens(
	prefix: string,
	maxMatches = MAX_PREFIX_EXPANSIONS,
	includeSymbols = false
): string[] {
	if (!prefix) return [];
	ensureVocab();
	let lo = 0;
	let hi = sortedVocab.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (sortedVocab[mid] < prefix) lo = mid + 1;
		else hi = mid;
	}
	const matches: string[] = [];
	for (let i = lo; i < sortedVocab.length; i++) {
		const tok = sortedVocab[i];
		if (!tok.startsWith(prefix)) break;
		if (tok === prefix) continue;
		// For regular word queries, only match word-like continuations (not unrelated symbols)
		if (!includeSymbols && HAS_NON_WORD_RE.test(tok) && !tok.includes("'")) continue;
		matches.push(tok);
	}
	if (matches.length > maxMatches) {
		matches.sort(
			(a, b) => a.length - b.length || (postings.get(b)?.size ?? 0) - (postings.get(a)?.size ?? 0)
		);
		return matches.slice(0, maxMatches);
	}
	return matches;
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) distance with early exit once
 * the minimum value in a row exceeds `maxDist`. Treats adjacent transpositions
 * (e.g. `svlete` -> `svelte`) as edit distance 1.
 */
export function editDistanceBounded(a: string, b: string, maxDist: number): number {
	const la = a.length;
	const lb = b.length;
	if (Math.abs(la - lb) > maxDist) return maxDist + 1;
	if (a === b) return 0;
	if (la === 0) return lb;
	if (lb === 0) return la;

	const prev2 = new Int32Array(lb + 1);
	const prev1 = new Int32Array(lb + 1);
	const curr = new Int32Array(lb + 1);
	for (let j = 0; j <= lb; j++) prev1[j] = j;

	for (let i = 1; i <= la; i++) {
		curr[0] = i;
		let rowMin = i;
		const ca = a.charCodeAt(i - 1);
		for (let j = 1; j <= lb; j++) {
			const cb = b.charCodeAt(j - 1);
			const cost = ca === cb ? 0 : 1;
			let v = Math.min(
				prev1[j] + 1, // deletion
				curr[j - 1] + 1, // insertion
				prev1[j - 1] + cost // substitution
			);
			if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
				const trans = prev2[j - 2] + 1;
				if (trans < v) v = trans;
			}
			curr[j] = v;
			if (v < rowMin) rowMin = v;
		}
		if (rowMin > maxDist) return maxDist + 1;
		prev2.set(prev1);
		prev1.set(curr);
	}
	return prev1[lb];
}

function findFuzzyTokens(term: string): { token: string; dist: number }[] {
	if (term.length < 4 || HAS_NON_WORD_RE.test(term)) return [];
	const maxDist = term.length >= 8 ? 2 : 1;
	ensureVocab();

	const out: { token: string; dist: number; df: number }[] = [];
	const minLen = Math.max(3, term.length - maxDist);
	const maxLen = term.length + maxDist;

	for (let len = minLen; len <= maxLen; len++) {
		const bucket = vocabByLen.get(len);
		if (!bucket) continue;
		for (const cand of bucket) {
			if (cand === term || HAS_NON_WORD_RE.test(cand)) continue;
			// For short 4-char words, require matching first char or first-two transposition
			// to prevent noisy matches like `dark` -> `mark`/`park`/`bark`.
			if (term.length === 4) {
				const sameFirst = cand[0] === term[0];
				const swappedFirst = cand[0] === term[1] && cand[1] === term[0];
				if (!sameFirst && !swappedFirst) continue;
			}
			const dist = editDistanceBounded(term, cand, maxDist);
			if (dist <= maxDist) {
				out.push({ token: cand, dist, df: postings.get(cand)?.size ?? 0 });
			}
		}
	}

	out.sort((a, b) => a.dist - b.dist || b.df - a.df || a.token.length - b.token.length);
	return out.slice(0, MAX_FUZZY_EXPANSIONS).map(({ token, dist }) => ({ token, dist }));
}

function computeIdf(df: number, totalDocs: number): number {
	const n = Math.max(totalDocs, 1);
	return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

function expandTerm(
	tok: QueryToken,
	opts: { allowPlural: boolean; allowPrefix: boolean; allowFuzzy: boolean; fuzzyOnlyIfMissing?: boolean }
): ExpandedTerm {
	const variants = new Map<string, number>();
	const prefixTokens = new Set<string>();
	const convIds = new Set<string>();
	const totalDocs = cache.size;

	const addVariant = (v: string, quality: number, isPrefix = false) => {
		const set = postings.get(v);
		if (!set || set.size === 0) return;
		const prev = variants.get(v);
		if (prev === undefined || quality > prev) variants.set(v, quality);
		if (isPrefix) prefixTokens.add(v);
		for (const id of set) convIds.add(id);
	};

	// 1. Exact match
	addVariant(tok.raw, 1.0);
	// Apostrophe fallback (`don't` <-> `dont`)
	if (!tok.isSymbol && tok.raw.includes("'")) {
		addVariant(tok.raw.replace(/'/g, ''), 0.96);
	}

	// 2. Safe plural/singular match
	if (opts.allowPlural && !tok.isSymbol) {
		for (const p of getSafePlurals(tok.raw)) {
			addVariant(p, 0.92);
		}
	}

	const hadExactOrPlural = convIds.size > 0;

	// 3. Prefix match (word-start only; for symbols like `$sta` or `quantum_pine`, only when exact didn't match)
	if (opts.allowPrefix && (!tok.isSymbol || !hadExactOrPlural)) {
		for (const pref of findPrefixTokens(tok.raw, MAX_PREFIX_EXPANSIONS, tok.isSymbol)) {
			if (variants.has(pref)) continue;
			const ratio = tok.raw.length / pref.length;
			addVariant(pref, 0.4 + 0.35 * ratio, true);
		}
	}

	// 4. Fuzzy typo expansion (when requested)
	if (opts.allowFuzzy && !tok.isSymbol && (!opts.fuzzyOnlyIfMissing || !hadExactOrPlural)) {
		for (const { token, dist } of findFuzzyTokens(tok.raw)) {
			if (variants.has(token)) continue;
			addVariant(token, dist === 1 ? 0.55 : 0.35);
		}
	}

	// 5. Fallback regex scan for rare unindexed symbol fragments (e.g. `a+b` inside `x=a+b`)
	let fallbackRegex: RegExp | undefined;
	if (tok.isSymbol && convIds.size === 0) {
		const re = buildTermRegex(tok.raw, { wordBoundary: true, prefix: opts.allowPrefix && tok.allowPrefix });
		for (const entry of cache.values()) {
			re.lastIndex = 0;
			if (re.test(entry.titleFolded) || entry.messages.some((m) => ((re.lastIndex = 0), re.test(m.folded)))) {
				convIds.add(entry.id);
			}
		}
		if (convIds.size > 0) {
			fallbackRegex = re;
		}
	}

	const idf = computeIdf(convIds.size, totalDocs);
	return {
		queryRaw: tok.raw,
		isSymbol: tok.isSymbol,
		allowPrefix: opts.allowPrefix,
		variants,
		prefixTokens,
		convIds,
		fallbackRegex,
		idf
	};
}

// ---------------------------------------------------------------------------
// Field Matching, Proximity & BM25 Scoring
// ---------------------------------------------------------------------------

function matchTermInField(
	et: ExpandedTerm,
	termFreqs: Map<string, number>,
	foldedText: string
): { tf: number; quality: number; matchedToken: string; isPrefix: boolean } | null {
	let bestQuality = 0;
	let bestToken = '';
	let bestIsPrefix = false;
	let totalTf = 0;

	for (const [v, q] of et.variants) {
		const c = termFreqs.get(v);
		if (c) {
			totalTf += c;
			if (q > bestQuality) {
				bestQuality = q;
				bestToken = v;
				bestIsPrefix = et.prefixTokens.has(v);
			}
		}
	}

	if (totalTf > 0) {
		return {
			tf: totalTf,
			quality: bestQuality,
			matchedToken: bestIsPrefix ? et.queryRaw : bestToken,
			isPrefix: bestIsPrefix
		};
	}

	if (et.fallbackRegex) {
		et.fallbackRegex.lastIndex = 0;
		let count = 0;
		while (et.fallbackRegex.exec(foldedText) !== null) {
			count++;
			if (count >= 10) break;
		}
		if (count > 0) {
			return { tf: count, quality: 1.0, matchedToken: et.queryRaw, isPrefix: false };
		}
	}

	return null;
}

function bm25TermScore(tf: number, idf: number, fieldLen: number, avgLen: number): number {
	const k1 = 1.2;
	const b = 0.55;
	const denom = tf + k1 * (1 - b + b * (fieldLen / Math.max(avgLen, 1)));
	return idf * ((tf * (k1 + 1)) / Math.max(denom, 0.001));
}

function regexMatches(re: RegExp, text: string): boolean {
	re.lastIndex = 0;
	return re.test(text);
}

/**
 * Computes the tightest character span in `foldedText` that covers at least one
 * occurrence of every required term. Uses a linear two-pointer sliding window.
 */
function minTermSpanInText(
	foldedText: string,
	matchedSpecs: { token: string; isPrefix: boolean }[]
): number {
	if (matchedSpecs.length <= 1) return 0;

	const events: { pos: number; end: number; termIdx: number }[] = [];
	for (let t = 0; t < matchedSpecs.length; t++) {
		const spec = matchedSpecs[t];
		const re = buildTermRegex(spec.token, { wordBoundary: true, prefix: spec.isPrefix });
		let count = 0;
		for (const m of foldedText.matchAll(re)) {
			if (m.index === undefined) continue;
			events.push({ pos: m.index, end: m.index + m[0].length, termIdx: t });
			if (++count >= 40) break; // bound work on huge repetitive messages
		}
	}

	if (events.length === 0) return Infinity;
	events.sort((a, b) => a.pos - b.pos);

	const needed = matchedSpecs.length;
	const counts = new Int32Array(needed);
	let covered = 0;
	let left = 0;
	let bestSpan = Infinity;

	for (let right = 0; right < events.length; right++) {
		const rIdx = events[right].termIdx;
		if (counts[rIdx] === 0) covered++;
		counts[rIdx]++;

		while (covered === needed && left <= right) {
			const span = events[right].end - events[left].pos;
			if (span < bestSpan) bestSpan = span;
			const lIdx = events[left].termIdx;
			counts[lIdx]--;
			if (counts[lIdx] === 0) covered--;
			left++;
		}
	}

	return bestSpan;
}

function recencyBonus(updatedAt: number, nowMs: number): number {
	if (!updatedAt || updatedAt <= 0) return 0;
	const ageDays = Math.max(0, (nowMs - updatedAt) / 86_400_000);
	return 10 / (1 + ageDays / 30);
}

// ---------------------------------------------------------------------------
// Cluster & Phrase-Centered Snippet Extraction
// ---------------------------------------------------------------------------

export function makeSnippet(
	text: string,
	terms: string[],
	maxLen = 120,
	opts?: { phrases?: string[]; prefixTerms?: string[] }
): string {
	const collapsed = text.replace(/\s+/g, ' ').trim();
	if (!collapsed) return '';
	if (collapsed.length <= maxLen) return collapsed;

	const { folded, origIndex } = foldWithMap(collapsed);
	const prefixSet = new Set((opts?.prefixTerms ?? []).map((t) => foldText(t.trim())).filter(Boolean));
	const cleanPhrases = [...new Set((opts?.phrases ?? []).map((p) => foldText(p.trim())).filter(Boolean))].sort(
		(a, b) => b.length - a.length
	);
	const cleanTerms = [...new Set(terms.map((t) => foldText(t.trim())).filter(Boolean))];

	let anchorStart = -1;
	let anchorEnd = -1;

	// 1. Prioritize exact phrase matches
	for (const phrase of cleanPhrases) {
		const parts = phrase.split(/\s+/).filter(Boolean);
		if (parts.length === 0) continue;
		const re = buildPhraseRegex(parts, { allowLastPrefix: prefixSet.has(parts[parts.length - 1]) });
		if (!re) continue;
		re.lastIndex = 0;
		const m = re.exec(folded);
		if (m && m.index !== undefined) {
			const mapped = mapFoldedRange(origIndex, m.index, m.index + m[0].length, collapsed.length);
			anchorStart = mapped.start;
			anchorEnd = mapped.end;
			break;
		}
	}

	// 2. Otherwise, find the densest / tightest cluster covering the most distinct terms
	if (anchorStart === -1 && cleanTerms.length > 0) {
		const spans: { start: number; end: number; termIdx: number }[] = [];
		for (let t = 0; t < cleanTerms.length; t++) {
			const term = cleanTerms[t];
			const re = buildTermRegex(term, { wordBoundary: true, prefix: prefixSet.has(term) });
			let foundAny = false;
			let count = 0;
			for (const m of folded.matchAll(re)) {
				if (m.index === undefined || m[0].length === 0) continue;
				const mapped = mapFoldedRange(origIndex, m.index, m.index + m[0].length, collapsed.length);
				spans.push({ start: mapped.start, end: mapped.end, termIdx: t });
				foundAny = true;
				if (++count >= 40) break;
			}
			// Fallback to plain substring if boundary regex missed (e.g. direct caller with fragment)
			if (!foundAny) {
				const idx = folded.indexOf(term);
				if (idx !== -1) {
					const mapped = mapFoldedRange(origIndex, idx, idx + term.length, collapsed.length);
					spans.push({ start: mapped.start, end: mapped.end, termIdx: t });
				}
			}
		}

		if (spans.length > 0) {
			spans.sort((a, b) => a.start - b.start);
			const windowBudget = Math.max(40, maxLen - 16);
			const counts = new Int32Array(cleanTerms.length);
			let distinct = 0;
			let left = 0;
			let bestDistinct = 0;
			let bestSpanLen = Infinity;
			let bestStart = spans[0].start;
			let bestEnd = spans[0].end;

			for (let right = 0; right < spans.length; right++) {
				const rIdx = spans[right].termIdx;
				if (counts[rIdx] === 0) distinct++;
				counts[rIdx]++;

				// Shrink window while exceeding snippet budget (if > 1 element)
				while (left < right && spans[right].end - spans[left].start > windowBudget) {
					const lIdx = spans[left].termIdx;
					counts[lIdx]--;
					if (counts[lIdx] === 0) distinct--;
					left++;
				}

				// Also trim redundant duplicate terms from the left edge to tighten the cluster
				while (left < right && counts[spans[left].termIdx] > 1) {
					counts[spans[left].termIdx]--;
					left++;
				}

				const spanLen = spans[right].end - spans[left].start;
				if (distinct > bestDistinct || (distinct === bestDistinct && spanLen < bestSpanLen)) {
					bestDistinct = distinct;
					bestSpanLen = spanLen;
					bestStart = spans[left].start;
					bestEnd = spans[right].end;
				}
			}

			anchorStart = bestStart;
			anchorEnd = bestEnd;
		}
	}

	if (anchorStart === -1) {
		anchorStart = 0;
		anchorEnd = 0;
	}

	// Center window around the anchor cluster/phrase
	const clusterLen = Math.max(0, anchorEnd - anchorStart);
	let start: number;
	if (clusterLen > 0 && clusterLen < maxLen - 20) {
		const padBefore = Math.floor((maxLen - clusterLen) / 2);
		start = Math.max(0, anchorStart - padBefore);
	} else {
		start = Math.max(0, anchorStart - 30);
	}

	let end = Math.min(collapsed.length, start + maxLen);
	if (end === collapsed.length) {
		start = Math.max(0, collapsed.length - maxLen);
	}

	// Trim cleanly to word boundaries without cutting into the anchor match
	if (start > 0) {
		const sp = collapsed.indexOf(' ', start);
		if (sp !== -1 && sp < anchorStart && sp - start < 20) start = sp + 1;
	}
	if (end < collapsed.length) {
		const sp = collapsed.lastIndexOf(' ', end);
		if (sp > Math.max(start + 20, anchorEnd)) end = sp;
	}

	const prefix = start > 0 ? '…' : '';
	const suffix = end < collapsed.length ? '…' : '';
	return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`;
}

// ---------------------------------------------------------------------------
// Core Pass Execution (Inverted Index Intersection + Clean-Unit Scoring)
// ---------------------------------------------------------------------------

interface PassOptions {
	phrases: PhraseClause[];
	terms: QueryToken[];
	autoPhraseTokens: QueryToken[];
	starred: boolean;
	allowPlural: boolean;
	allowLastPrefix: boolean;
	allowFuzzy: boolean;
	fuzzyOnlyIfMissing?: boolean;
	fuzzyTag: boolean;
	folderById: Map<string, Folder>;
	nowMs: number;
}

function runSearchPass(opts: PassOptions): CandidateScore[] {
	const { phrases, terms, autoPhraseTokens, starred, folderById, nowMs } = opts;
	if (phrases.length === 0 && terms.length === 0) return [];

	// 1. Compile quoted phrases
	const compiledPhrases: CompiledPhrase[] = [];
	for (const clause of phrases) {
		const re = buildPhraseRegex(
			clause.tokens.map((t) => t.raw),
			{ allowLastPrefix: clause.allowLastPrefix }
		);
		if (!re) continue;
		compiledPhrases.push({
			clause,
			regex: re,
			filterTokens: clause.tokens
		});
	}

	// 2. Expand all unquoted terms + filter tokens from quoted phrases
	const expandedTerms: ExpandedTerm[] = terms.map((tok) =>
		expandTerm(tok, {
			allowPlural: opts.allowPlural,
			allowPrefix: opts.allowLastPrefix && tok.allowPrefix,
			allowFuzzy: opts.allowFuzzy,
			fuzzyOnlyIfMissing: opts.fuzzyOnlyIfMissing
		})
	);

	// Also build fast posting filters for every token inside required quoted phrases
	const phraseFilterExpansions: ExpandedTerm[] = [];
	for (const cp of compiledPhrases) {
		for (let i = 0; i < cp.filterTokens.length; i++) {
			const tok = cp.filterTokens[i];
			const isLastUnclosed = cp.clause.allowLastPrefix && i === cp.filterTokens.length - 1;
			phraseFilterExpansions.push(
				expandTerm(tok, {
					allowPlural: false,
					allowPrefix: isLastUnclosed,
					allowFuzzy: false
				})
			);
		}
	}

	// 3. Intersect posting sets (rarest term first!)
	const allFilters = [...expandedTerms, ...phraseFilterExpansions];
	if (allFilters.length === 0) return [];
	allFilters.sort((a, b) => a.convIds.size - b.convIds.size);
	if (allFilters[0].convIds.size === 0) return [];

	const candidateIds: string[] = [];
	for (const id of allFilters[0].convIds) {
		const entry = cache.get(id);
		if (!entry) continue;
		if (starred && !entry.starred) continue;
		let ok = true;
		for (let i = 1; i < allFilters.length; i++) {
			if (!allFilters[i].convIds.has(id)) {
				ok = false;
				break;
			}
		}
		if (ok) candidateIds.push(id);
	}
	if (candidateIds.length === 0) return [];

	// Optional automatic phrase regex for 2+ unquoted words
	const autoPhraseRaw = autoPhraseTokens.map((t) => t.raw).join(' ');
	const autoPhraseRe =
		autoPhraseTokens.length >= 2
			? buildPhraseRegex(
					autoPhraseTokens.map((t) => t.raw),
					{ allowLastPrefix: false }
				)
			: null;

	const avgMsgLen = totalMsgCount > 0 ? totalMsgTokens / totalMsgCount : 40;
	const totalClauseCount = compiledPhrases.length + expandedTerms.length;
	const fullNormalized = [
		...compiledPhrases.map((p) => p.clause.raw),
		...terms.map((t) => t.raw)
	].join(' ');

	const scored: CandidateScore[] = [];

	for (const id of candidateIds) {
		const entry = cache.get(id)!;
		const recency = recencyBonus(entry.updatedAt, nowMs);

		// Evaluate title coverage
		const titlePhraseHits: boolean[] = compiledPhrases.map((cp) => regexMatches(cp.regex, entry.titleFolded));
		const titleTermMatches = expandedTerms.map((et) =>
			matchTermInField(et, entry.titleTermFreqs, entry.titleFolded)
		);
		const titleCoversAll =
			titlePhraseHits.every(Boolean) && titleTermMatches.every((m) => m !== null);

		let bestScore = -1;
		let bestHit: SearchHit | null = null;

		// ---- Unit 1: Title covers ALL clauses ----
		if (titleCoversAll) {
			let bm25Sum = 0;
			let qualSum = 0;
			const matchedTerms = new Set<string>();
			const prefixTerms = new Set<string>();
			const matchedPhrases = new Set<string>();

			for (const cp of compiledPhrases) {
				matchedPhrases.add(cp.clause.raw);
				for (const tok of cp.clause.tokens) {
					matchedTerms.add(tok.raw);
					if (cp.clause.allowLastPrefix && tok.allowPrefix) prefixTerms.add(tok.raw);
				}
				qualSum += 1.0;
				bm25Sum += 4;
			}
			for (let i = 0; i < expandedTerms.length; i++) {
				const m = titleTermMatches[i]!;
				matchedTerms.add(m.matchedToken);
				if (m.isPrefix) prefixTerms.add(m.matchedToken);
				qualSum += m.quality;
				bm25Sum += bm25TermScore(m.tf, expandedTerms[i].idf, entry.titleTokenCount, 5);
			}

			const avgQual = qualSum / Math.max(totalClauseCount, 1);
			let base = 620;

			const hasAutoPhrase = autoPhraseRe ? regexMatches(autoPhraseRe, entry.titleFolded) : false;
			if (hasAutoPhrase) matchedPhrases.add(autoPhraseRaw);

			if (entry.titleFolded === fullNormalized) {
				base = 1000;
			} else if (
				(compiledPhrases.length > 0 && entry.titleFolded.startsWith(compiledPhrases[0].clause.raw)) ||
				(fullNormalized.length > 0 && entry.titleFolded.startsWith(fullNormalized))
			) {
				base = 860;
			} else if (hasAutoPhrase || compiledPhrases.length > 0) {
				base = 760;
			}

			const score = base * avgQual + Math.min(80, bm25Sum * 6) + recency;
			bestScore = score;
			bestHit = {
				id: entry.id,
				title: entry.title,
				updatedAt: entry.updatedAt,
				folderId: entry.folderId,
				folderPath: folderBreadcrumb(entry.folderId, folderById),
				pinned: entry.pinned,
				starred: entry.starred,
				matchType: 'title',
				matchedTerms: [...matchedTerms],
				...(matchedPhrases.size > 0 ? { matchedPhrases: [...matchedPhrases] } : {}),
				...(prefixTerms.size > 0 ? { prefixTerms: [...prefixTerms] } : {}),
				...(opts.fuzzyTag ? { fuzzy: true } : {})
			};
		}

		// ---- Unit 2: Single message covers ALL clauses ----
		// Skip message scan if Title already scored at exact/prefix-title level?
		// Keep scanning ONLY when title didn't cover all clauses, so title matches stay clean
		// without unnecessary snippets (matching LiteChat's sidebar UX).
		if (!titleCoversAll) {
			let bestMsgScore = -1;
			let bestMsg: IndexedMessage | null = null;
			let bestMsgInfo: FieldMatchInfo | null = null;
			let matchingMsgCount = 0;

			// Track per-message partial matches for Unit 3 (Title + Msg) and Unit 4 (Adjacent Q&A)
			const msgPhraseFlags: boolean[][] = [];
			const msgTermMatches: (ReturnType<typeof matchTermInField>[])[] = [];

			for (let mIdx = 0; mIdx < entry.messages.length; mIdx++) {
				const msg = entry.messages[mIdx];

				// Quick pre-check on unquoted terms using O(1) Map lookup
				const tMatches = expandedTerms.map((et) => matchTermInField(et, msg.termFreqs, msg.folded));
				const pFlags = compiledPhrases.map((cp) => {
					// Skip regex if any required phrase token is absent from msg.termFreqs
					const hasTokens = cp.clause.allowLastPrefix
						? true
						: cp.filterTokens.every((tok) => tok.isSymbol || msg.termFreqs.has(tok.raw));
					return hasTokens && regexMatches(cp.regex, msg.folded);
				});

				msgPhraseFlags.push(pFlags);
				msgTermMatches.push(tMatches);

				const msgCoversAll = pFlags.every(Boolean) && tMatches.every((m) => m !== null);
				if (!msgCoversAll) continue;

				matchingMsgCount++;
				let bm25Sum = 0;
				let qualSum = 0;
				const matchedTerms = new Set<string>();
				const prefixTerms = new Set<string>();
				const matchedPhrases = new Set<string>();
				const spanSpecs: { token: string; isPrefix: boolean }[] = [];

				for (const cp of compiledPhrases) {
					matchedPhrases.add(cp.clause.raw);
					for (const tok of cp.clause.tokens) {
						matchedTerms.add(tok.raw);
						const isPref = cp.clause.allowLastPrefix && tok.allowPrefix;
						if (isPref) prefixTerms.add(tok.raw);
						spanSpecs.push({ token: tok.raw, isPrefix: isPref });
					}
					qualSum += 1.0;
					bm25Sum += 3.5;
				}

				for (let i = 0; i < expandedTerms.length; i++) {
					const tm = tMatches[i]!;
					matchedTerms.add(tm.matchedToken);
					if (tm.isPrefix) prefixTerms.add(tm.matchedToken);
					spanSpecs.push({ token: tm.matchedToken, isPrefix: tm.isPrefix });
					qualSum += tm.quality;
					bm25Sum += bm25TermScore(tm.tf, expandedTerms[i].idf, msg.tokenCount, avgMsgLen);
				}

				const avgQual = qualSum / Math.max(totalClauseCount, 1);
				const hasAutoPhrase = autoPhraseRe ? regexMatches(autoPhraseRe, msg.folded) : false;
				if (hasAutoPhrase) matchedPhrases.add(autoPhraseRaw);

				let base: number;
				if (hasAutoPhrase || (compiledPhrases.length > 0 && expandedTerms.length === 0)) {
					base = 520;
				} else {
					const span = minTermSpanInText(msg.folded, spanSpecs);
					const proximityBonus = Number.isFinite(span) ? 140 / (1 + span / 60) : 0;
					base = (compiledPhrases.length > 0 ? 420 : 350) + proximityBonus;
				}

				const msgScore = base * avgQual + Math.min(75, bm25Sum * 6);
				// Small tie-margin (<= 3 pts) favors the more recent message within a chat
				if (bestMsg === null || msgScore >= bestMsgScore - 3) {
					bestMsgScore = Math.max(bestMsgScore, msgScore);
					bestMsg = msg;
					bestMsgInfo = { matchedTerms, prefixTerms, matchedPhrases, bm25: bm25Sum, avgQuality: avgQual };
				}
			}

			if (bestMsg && bestMsgInfo) {
				const densityBonus = matchingMsgCount > 1 ? Math.min(25, Math.log2(matchingMsgCount) * 8) : 0;
				const score = bestMsgScore + densityBonus + recency;
				const termsArr = [...bestMsgInfo.matchedTerms];
				const phrasesArr = [...bestMsgInfo.matchedPhrases];
				const prefixArr = [...bestMsgInfo.prefixTerms];
				bestScore = score;
				bestHit = {
					id: entry.id,
					title: entry.title,
					updatedAt: entry.updatedAt,
					folderId: entry.folderId,
					folderPath: folderBreadcrumb(entry.folderId, folderById),
					pinned: entry.pinned,
					starred: entry.starred,
					matchType: 'message',
					messageIndex: bestMsg.index,
					snippet: makeSnippet(bestMsg.text, termsArr, 120, {
						phrases: phrasesArr,
						prefixTerms: prefixArr
					}),
					matchedTerms: termsArr,
					...(phrasesArr.length > 0 ? { matchedPhrases: phrasesArr } : {}),
					...(prefixArr.length > 0 ? { prefixTerms: prefixArr } : {}),
					...(opts.fuzzyTag ? { fuzzy: true } : {})
				};
			}

			// ---- Unit 3: Title + Single Message cover ALL clauses ----
			const titleMatchedAny = titlePhraseHits.some(Boolean) || titleTermMatches.some((m) => m !== null);
			if (!bestHit && titleMatchedAny) {
				let bestTmScore = -1;
				let bestTmMsg: IndexedMessage | null = null;
				let bestTmTerms = new Set<string>();
				let bestTmPrefix = new Set<string>();
				let bestTmPhrases = new Set<string>();
				let bestSnippetTerms = new Set<string>();

				for (let mIdx = 0; mIdx < entry.messages.length; mIdx++) {
					const pFlags = msgPhraseFlags[mIdx];
					const tMatches = msgTermMatches[mIdx];

					let allCovered = true;
					for (let p = 0; p < compiledPhrases.length; p++) {
						if (!titlePhraseHits[p] && !pFlags[p]) {
							allCovered = false;
							break;
						}
					}
					if (!allCovered) continue;

					for (let t = 0; t < expandedTerms.length; t++) {
						if (!titleTermMatches[t] && !tMatches[t]) {
							allCovered = false;
							break;
						}
					}
					if (!allCovered) continue;

					// Must actually contribute something from the message
					const msgContributes = pFlags.some(Boolean) || tMatches.some((m) => m !== null);
					if (!msgContributes) continue;

					const msg = entry.messages[mIdx];
					let bm25Sum = 0;
					let qualSum = 0;
					const mTerms = new Set<string>();
					const mPrefix = new Set<string>();
					const mPhrases = new Set<string>();
					const snippetTerms = new Set<string>();

					for (let p = 0; p < compiledPhrases.length; p++) {
						const cp = compiledPhrases[p];
						mPhrases.add(cp.clause.raw);
						for (const tok of cp.clause.tokens) {
							mTerms.add(tok.raw);
							if (pFlags[p]) snippetTerms.add(tok.raw);
							if (cp.clause.allowLastPrefix && tok.allowPrefix) mPrefix.add(tok.raw);
						}
						qualSum += 1.0;
						bm25Sum += 3;
					}
					for (let t = 0; t < expandedTerms.length; t++) {
						const titleM = titleTermMatches[t];
						const msgM = tMatches[t];
						const chosen =
							titleM && msgM ? (titleM.quality >= msgM.quality ? titleM : msgM) : (titleM ?? msgM)!;
						mTerms.add(chosen.matchedToken);
						if (chosen.isPrefix) mPrefix.add(chosen.matchedToken);
						if (msgM) {
							snippetTerms.add(msgM.matchedToken);
							mTerms.add(msgM.matchedToken);
							if (msgM.isPrefix) mPrefix.add(msgM.matchedToken);
							bm25Sum += bm25TermScore(msgM.tf, expandedTerms[t].idf, msg.tokenCount, avgMsgLen);
						} else if (titleM) {
							bm25Sum += bm25TermScore(titleM.tf, expandedTerms[t].idf, entry.titleTokenCount, 5);
						}
						qualSum += chosen.quality;
					}

					const avgQual = qualSum / Math.max(totalClauseCount, 1);
					const score = 280 * avgQual + Math.min(60, bm25Sum * 5) + recency;
					if (bestTmMsg === null || score >= bestTmScore - 2) {
						bestTmScore = Math.max(bestTmScore, score);
						bestTmMsg = msg;
						bestTmTerms = mTerms;
						bestTmPrefix = mPrefix;
						bestTmPhrases = mPhrases;
						bestSnippetTerms = snippetTerms;
					}
				}

				if (bestTmMsg) {
					const termsArr = [...bestTmTerms];
					const phrasesArr = [...bestTmPhrases];
					const prefixArr = [...bestTmPrefix];
					bestScore = bestTmScore;
					bestHit = {
						id: entry.id,
						title: entry.title,
						updatedAt: entry.updatedAt,
						folderId: entry.folderId,
						folderPath: folderBreadcrumb(entry.folderId, folderById),
						pinned: entry.pinned,
						starred: entry.starred,
						matchType: 'message',
						messageIndex: bestTmMsg.index,
						snippet: makeSnippet(bestTmMsg.text, [...bestSnippetTerms], 120, {
							phrases: phrasesArr,
							prefixTerms: prefixArr
						}),
						matchedTerms: termsArr,
						...(phrasesArr.length > 0 ? { matchedPhrases: phrasesArr } : {}),
						...(prefixArr.length > 0 ? { prefixTerms: prefixArr } : {}),
						...(opts.fuzzyTag ? { fuzzy: true } : {})
					};
				}
			}

			// ---- Unit 4: Adjacent Q&A Pair (user + immediate assistant reply) ----
			if (!bestHit && totalClauseCount >= 2) {
				let bestPairScore = -1;
				let bestPairMsg: IndexedMessage | null = null;
				let bestPairTerms = new Set<string>();
				let bestPairPrefix = new Set<string>();
				let bestPairPhrases = new Set<string>();
				let bestPairSnippetTerms = new Set<string>();

				for (let k = 0; k + 1 < entry.messages.length; k++) {
					const uMsg = entry.messages[k];
					const aMsg = entry.messages[k + 1];
					if (uMsg.role !== 'user' || aMsg.role !== 'assistant') continue;

					const uPhrases = msgPhraseFlags[k];
					const aPhrases = msgPhraseFlags[k + 1];
					const uTerms = msgTermMatches[k];
					const aTerms = msgTermMatches[k + 1];

					let allCovered = true;
					for (let p = 0; p < compiledPhrases.length; p++) {
						if (!uPhrases[p] && !aPhrases[p]) {
							allCovered = false;
							break;
						}
					}
					if (!allCovered) continue;

					for (let t = 0; t < expandedTerms.length; t++) {
						if (!uTerms[t] && !aTerms[t]) {
							allCovered = false;
							break;
						}
					}
					if (!allCovered) continue;

					let bm25User = 0;
					let bm25Asst = 0;
					let uClauseCount = 0;
					let aClauseCount = 0;
					let uIdf = 0;
					let aIdf = 0;
					let qualSum = 0;
					const mTerms = new Set<string>();
					const mPrefix = new Set<string>();
					const mPhrases = new Set<string>();
					const uSnipTerms = new Set<string>();
					const aSnipTerms = new Set<string>();

					for (let p = 0; p < compiledPhrases.length; p++) {
						const cp = compiledPhrases[p];
						mPhrases.add(cp.clause.raw);
						for (const tok of cp.clause.tokens) {
							mTerms.add(tok.raw);
							if (uPhrases[p]) uSnipTerms.add(tok.raw);
							if (aPhrases[p]) aSnipTerms.add(tok.raw);
							if (cp.clause.allowLastPrefix && tok.allowPrefix) mPrefix.add(tok.raw);
						}
						if (uPhrases[p]) {
							bm25User += 3;
							uClauseCount++;
							uIdf += 2;
						}
						if (aPhrases[p]) {
							bm25Asst += 3;
							aClauseCount++;
							aIdf += 2;
						}
						qualSum += 1.0;
					}

					for (let t = 0; t < expandedTerms.length; t++) {
						const um = uTerms[t];
						const am = aTerms[t];
						const chosen = um && am ? (um.quality >= am.quality ? um : am) : (um ?? am)!;
						mTerms.add(chosen.matchedToken);
						if (chosen.isPrefix) mPrefix.add(chosen.matchedToken);
						if (um) {
							uSnipTerms.add(um.matchedToken);
							mTerms.add(um.matchedToken);
							if (um.isPrefix) mPrefix.add(um.matchedToken);
							bm25User += bm25TermScore(um.tf, expandedTerms[t].idf, uMsg.tokenCount, avgMsgLen);
							uClauseCount++;
							uIdf += expandedTerms[t].idf;
						}
						if (am) {
							aSnipTerms.add(am.matchedToken);
							mTerms.add(am.matchedToken);
							if (am.isPrefix) mPrefix.add(am.matchedToken);
							bm25Asst += bm25TermScore(am.tf, expandedTerms[t].idf, aMsg.tokenCount, avgMsgLen);
							aClauseCount++;
							aIdf += expandedTerms[t].idf;
						}
						qualSum += chosen.quality;
					}

					const avgQual = qualSum / Math.max(totalClauseCount, 1);
					const score = 220 * avgQual + Math.min(55, (bm25User + bm25Asst) * 4) + recency;
					const pickAsst =
						aClauseCount !== uClauseCount ? aClauseCount > uClauseCount : aIdf >= uIdf - 1e-6;
					const targetMsg = pickAsst ? aMsg : uMsg;
					const snipTerms = pickAsst ? aSnipTerms : uSnipTerms;

					if (bestPairMsg === null || score >= bestPairScore - 2) {
						bestPairScore = Math.max(bestPairScore, score);
						bestPairMsg = targetMsg;
						bestPairTerms = mTerms;
						bestPairPrefix = mPrefix;
						bestPairPhrases = mPhrases;
						bestPairSnippetTerms = snipTerms;
					}
				}

				if (bestPairMsg) {
					const termsArr = [...bestPairTerms];
					const phrasesArr = [...bestPairPhrases];
					const prefixArr = [...bestPairPrefix];
					bestScore = bestPairScore;
					bestHit = {
						id: entry.id,
						title: entry.title,
						updatedAt: entry.updatedAt,
						folderId: entry.folderId,
						folderPath: folderBreadcrumb(entry.folderId, folderById),
						pinned: entry.pinned,
						starred: entry.starred,
						matchType: 'message',
						messageIndex: bestPairMsg.index,
						snippet: makeSnippet(bestPairMsg.text, [...bestPairSnippetTerms], 120, {
							phrases: phrasesArr,
							prefixTerms: prefixArr
						}),
						matchedTerms: termsArr,
						...(phrasesArr.length > 0 ? { matchedPhrases: phrasesArr } : {}),
						...(prefixArr.length > 0 ? { prefixTerms: prefixArr } : {}),
						...(opts.fuzzyTag ? { fuzzy: true } : {})
					};
				}
			}
		}

		if (bestHit && bestScore >= 0) {
			scored.push({ score: bestScore, hit: bestHit });
		}
	}

	return scored;
}

/**
 * Contiguous phrase-prefix booster for multi-word live typing:
 * e.g. typing `svelte run` matches `svelte runes` adjacently without pulling in
 * unrelated `dark ... model` hits when searching `dark mode`.
 */
function runContiguousPhrasePrefixPass(
	autoPhraseTokens: QueryToken[],
	starred: boolean,
	folderById: Map<string, Folder>,
	nowMs: number,
	excludeIds: Set<string>
): CandidateScore[] {
	if (autoPhraseTokens.length < 2) return [];
	const last = autoPhraseTokens[autoPhraseTokens.length - 1];
	if (!last.allowPrefix || last.isSymbol) return [];

	const phraseClause: PhraseClause = {
		raw: autoPhraseTokens.map((t) => t.raw).join(' '),
		tokens: autoPhraseTokens.map((t, idx) => ({
			...t,
			allowPrefix: idx === autoPhraseTokens.length - 1
		})),
		closed: false,
		allowLastPrefix: true
	};

	const rawHits = runSearchPass({
		phrases: [phraseClause],
		terms: [],
		autoPhraseTokens: [],
		starred,
		allowPlural: false,
		allowLastPrefix: true,
		allowFuzzy: false,
		fuzzyTag: false,
		folderById,
		nowMs
	});

	// Rank prefix-phrase hits cleanly below exact whole-word hits
	return rawHits
		.filter((r) => !excludeIds.has(r.hit.id))
		.map((r) => ({
			score: r.score * 0.62,
			hit: r.hit
		}));
}

// ---------------------------------------------------------------------------
// Public Search Entry Point (4-Stage Progressive Pipeline)
// ---------------------------------------------------------------------------

export async function searchConversations(opts: {
	query: string;
	starred?: boolean;
	limit?: number;
}): Promise<SearchHit[]> {
	const parsed = parseQuery(opts.query);
	if (parsed.phrases.length === 0 && parsed.terms.length === 0) return [];

	await syncCache();
	const folderById = await getFolderMap();
	const starred = Boolean(opts.starred);
	const nowMs = Date.now();
	const isSingleUnquotedWord = parsed.phrases.length === 0 && parsed.terms.length === 1;
	const hasTrailingPrefix = parsed.terms.some((t) => t.allowPrefix);

	// Stage 1: Sharp exact + safe plural pass
	// (Single-word queries also include word-start prefix right away for live autocomplete.)
	let scored = runSearchPass({
		phrases: parsed.phrases,
		terms: parsed.terms,
		autoPhraseTokens: parsed.autoPhraseTokens,
		starred,
		allowPlural: true,
		allowLastPrefix: isSingleUnquotedWord && hasTrailingPrefix,
		allowFuzzy: false,
		fuzzyTag: false,
		folderById,
		nowMs
	});

	// For multi-word live typing (e.g. `svelte run` -> `svelte runes`), also surface
	// contiguous phrase-prefix hits without allowing scattered prefix noise (`dark ... model`).
	if (!isSingleUnquotedWord && parsed.autoPhraseTokens.length >= 2 && hasTrailingPrefix) {
		const seen = new Set(scored.map((s) => s.hit.id));
		const phrasePrefixHits = runContiguousPhrasePrefixPass(
			parsed.autoPhraseTokens,
			starred,
			folderById,
			nowMs,
			seen
		);
		if (phrasePrefixHits.length > 0) {
			scored = [...scored, ...phrasePrefixHits];
		}
	}

	// Stage 2: Full last-word prefix type-ahead (only if Stage 1 found 0 hits on a
	// multi-word unquoted query, e.g. typing `svelte comp` -> `components in svelte`).
	if (scored.length === 0 && !isSingleUnquotedWord && hasTrailingPrefix) {
		scored = runSearchPass({
			phrases: parsed.phrases,
			terms: parsed.terms,
			autoPhraseTokens: parsed.autoPhraseTokens,
			starred,
			allowPlural: true,
			allowLastPrefix: true,
			allowFuzzy: false,
			fuzzyTag: false,
			folderById,
			nowMs
		});
	}

	// Stage 3: User-error rescue (only when Stages 1 & 2 found 0 hits)
	// 3a. Compound join (`svelte kit` -> `sveltekit`) & hyphenated split (`dark-mode` -> `dark mode`)
	if (scored.length === 0 && parsed.phrases.length === 0) {
		if (parsed.terms.length === 2 && !parsed.terms[0].isSymbol && !parsed.terms[1].isSymbol) {
			const joined: QueryToken = {
				raw: parsed.terms[0].raw + parsed.terms[1].raw,
				isSymbol: false,
				allowPrefix: parsed.terms[1].allowPrefix
			};
			scored = runSearchPass({
				phrases: [],
				terms: [joined],
				autoPhraseTokens: [],
				starred,
				allowPlural: true,
				allowLastPrefix: joined.allowPrefix,
				allowFuzzy: false,
				fuzzyTag: false,
				folderById,
				nowMs
			});
		} else if (parsed.terms.some((t) => t.isSymbol && /[\-_/]/.test(t.raw))) {
			const splitTerms: QueryToken[] = [];
			for (const t of parsed.terms) {
				if (t.isSymbol && /^[\p{L}\p{N}'\-_/]+$/u.test(t.raw)) {
					for (const part of t.raw.split(/[\-_/]+/).filter(Boolean)) {
						splitTerms.push({ raw: part, isSymbol: false, allowPrefix: false });
					}
				} else {
					splitTerms.push(t);
				}
			}
			if (splitTerms.length > parsed.terms.length) {
				scored = runSearchPass({
					phrases: [],
					terms: splitTerms,
					autoPhraseTokens: splitTerms,
					starred,
					allowPlural: true,
					allowLastPrefix: false,
					allowFuzzy: false,
					fuzzyTag: false,
					folderById,
					nowMs
				});
			}
		}
	}

	// 3b. Typo-tolerant Damerau-Levenshtein rescue on unquoted words (closed quoted phrases stay strict!)
	// First try expanding ONLY terms that have no exact/plural match (so `svlete runes` finds
	// `svelte runes` without dragging in `svelte rules`); if still empty, allow fuzzy on all terms >= 4 chars.
	if (scored.length === 0 && parsed.terms.some((t) => !t.isSymbol && t.raw.length >= 4)) {
		scored = runSearchPass({
			phrases: parsed.phrases,
			terms: parsed.terms,
			autoPhraseTokens: parsed.autoPhraseTokens,
			starred,
			allowPlural: true,
			allowLastPrefix: hasTrailingPrefix,
			allowFuzzy: true,
			fuzzyOnlyIfMissing: true,
			fuzzyTag: true,
			folderById,
			nowMs
		});
		if (scored.length === 0) {
			scored = runSearchPass({
				phrases: parsed.phrases,
				terms: parsed.terms,
				autoPhraseTokens: parsed.autoPhraseTokens,
				starred,
				allowPlural: true,
				allowLastPrefix: hasTrailingPrefix,
				allowFuzzy: true,
				fuzzyOnlyIfMissing: false,
				fuzzyTag: true,
				folderById,
				nowMs
			});
		}
	}

	// Stage 4: Stopword relaxation for natural-language 3+ word queries (e.g. `how to fix dark mode`)
	if (scored.length === 0 && parsed.terms.length >= 3) {
		const contentTerms = parsed.terms.filter((t) => t.isSymbol || !STOPWORDS.has(t.raw));
		if (contentTerms.length > 0 && contentTerms.length < parsed.terms.length) {
			const contentAutoPhrase =
				parsed.phrases.length === 0 && contentTerms.length >= 2 ? contentTerms : [];
			scored = runSearchPass({
				phrases: parsed.phrases,
				terms: contentTerms,
				autoPhraseTokens: contentAutoPhrase,
				starred,
				allowPlural: true,
				allowLastPrefix: hasTrailingPrefix,
				allowFuzzy: false,
				fuzzyTag: true,
				folderById,
				nowMs
			});
			// Also allow typo rescue on the content terms if still empty
			if (scored.length === 0 && contentTerms.some((t) => !t.isSymbol && t.raw.length >= 4)) {
				scored = runSearchPass({
					phrases: parsed.phrases,
					terms: contentTerms,
					autoPhraseTokens: contentAutoPhrase,
					starred,
					allowPlural: true,
					allowLastPrefix: hasTrailingPrefix,
					allowFuzzy: true,
					fuzzyTag: true,
					folderById,
					nowMs
				});
			}
		}
	}

	scored.sort(
		(a, b) =>
			b.score - a.score || b.hit.updatedAt - a.hit.updatedAt || a.hit.id.localeCompare(b.hit.id)
	);
	const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 100);
	return scored.slice(0, limit).map((s) => s.hit);
}
