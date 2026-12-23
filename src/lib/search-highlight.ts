export interface HighlightSegment {
	text: string;
	hit: boolean;
}

export interface JumpHighlightSegment {
	text: string;
	hit: boolean;
	phraseHit?: boolean;
	termKey?: string;
}

export interface HighlightOptions {
	phrases?: string[];
	prefixTerms?: string[];
	wordBoundary?: boolean;
}

const NON_ASCII_RE = /[^\x00-\x7f]/;
const SMART_DOUBLE_QUOTES_RE = /[“”„‟«»]/g;
const SMART_SINGLE_QUOTES_RE = /[‘’]/g;
const DIACRITICS_RE = /[\u0300-\u036f]/g;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

export function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isWordChar(ch: string): boolean {
	return ch.length > 0 && WORD_CHAR_RE.test(ch);
}

/**
 * Case-folds text and normalizes diacritics and smart quotes.
 * Fast-paths pure ASCII strings directly to `toLowerCase()`.
 */
export function foldText(s: string): string {
	if (!NON_ASCII_RE.test(s)) return s.toLowerCase();
	return s
		.replace(SMART_DOUBLE_QUOTES_RE, '"')
		.replace(SMART_SINGLE_QUOTES_RE, "'")
		.normalize('NFD')
		.replace(DIACRITICS_RE, '')
		.toLowerCase();
}

/**
 * Folds text while preserving a UTF-16 offset map back into the original string
 * so regex match ranges in `folded` slice the original text accurately (including
 * composed/decomposed accents and surrogate pairs).
 * `origIndex` is `null` on the ASCII fast path (1:1 identity mapping).
 */
export function foldWithMap(s: string): { folded: string; origIndex: number[] | null } {
	if (!NON_ASCII_RE.test(s)) {
		return { folded: s.toLowerCase(), origIndex: null };
	}
	let folded = '';
	const origIndex: number[] = [];
	for (let i = 0; i < s.length; ) {
		const cp = s.codePointAt(i)!;
		const step = cp > 0xffff ? 2 : 1;
		const chunk = s.slice(i, i + step);
		const f = foldText(chunk);
		for (let j = 0; j < f.length; j++) {
			folded += f[j];
			origIndex.push(i);
		}
		i += step;
	}
	origIndex.push(s.length);
	return { folded, origIndex };
}

export function mapFoldedRange(
	origIndex: number[] | null,
	start: number,
	end: number,
	rawLength: number
): { start: number; end: number } {
	if (!origIndex) return { start, end };
	return {
		start: origIndex[start] ?? 0,
		end: origIndex[end] ?? rawLength
	};
}

/**
 * Builds a Unicode-aware regex for a folded term.
 * When `wordBoundary` is true (default), enforces letter/digit boundaries on
 * alphanumeric edges while preserving symbol tokens like `c++`, `$state`, `foo(bar)`.
 */
export function buildTermRegex(
	foldedTerm: string,
	opts?: { prefix?: boolean; wordBoundary?: boolean }
): RegExp {
	const escaped = escapeRegex(foldedTerm);
	if (opts?.wordBoundary === false) {
		return new RegExp(escaped, 'gu');
	}
	const startsWord = isWordChar(foldedTerm[0] ?? '');
	const endsWord = isWordChar(foldedTerm[foldedTerm.length - 1] ?? '');
	const left = startsWord ? '(?<![\\p{L}\\p{N}])' : '';
	const right = endsWord && !opts?.prefix ? '(?![\\p{L}\\p{N}])' : '';
	return new RegExp(`${left}${escaped}${right}`, 'gu');
}

/**
 * Builds a phrase regex for ordered folded tokens, allowing flexible whitespace,
 * hyphen, underscore, or slash separators between adjacent words.
 */
export function buildPhraseRegex(
	foldedTokens: string[],
	opts?: { allowLastPrefix?: boolean }
): RegExp | null {
	if (foldedTokens.length === 0) return null;
	const first = foldedTokens[0];
	const last = foldedTokens[foldedTokens.length - 1];
	const left = isWordChar(first[0] ?? '') ? '(?<![\\p{L}\\p{N}])' : '';
	const right =
		isWordChar(last[last.length - 1] ?? '') && !opts?.allowLastPrefix ? '(?![\\p{L}\\p{N}])' : '';
	const body = foldedTokens.map(escapeRegex).join('[\\s\\-_/]+');
	return new RegExp(`${left}${body}${right}`, 'gu');
}

interface MatchSpan {
	start: number;
	end: number;
	phraseHit: boolean;
	termKey: string;
}

function collectHighlightSpans(text: string, terms: string[], opts?: HighlightOptions): MatchSpan[] {
	const wordBoundary = opts?.wordBoundary ?? false;
	const cleanTerms = [...new Set(terms.map((t) => foldText(t.trim())).filter(Boolean))].sort(
		(a, b) => b.length - a.length
	);
	const cleanPhrases = [...new Set((opts?.phrases ?? []).map((p) => foldText(p.trim())).filter(Boolean))].sort(
		(a, b) => b.length - a.length
	);
	if (cleanTerms.length === 0 && cleanPhrases.length === 0) return [];

	const prefixSet = new Set((opts?.prefixTerms ?? []).map((t) => foldText(t.trim())).filter(Boolean));
	const { folded, origIndex } = foldWithMap(text);
	const spans: MatchSpan[] = [];

	// 1. Phrase spans (prioritized)
	for (const phrase of cleanPhrases) {
		const parts = phrase.split(/\s+/).filter(Boolean);
		if (parts.length === 0) continue;
		const lastIsPrefix = prefixSet.has(parts[parts.length - 1]);
		const re = buildPhraseRegex(parts, { allowLastPrefix: lastIsPrefix });
		if (!re) continue;
		for (const m of folded.matchAll(re)) {
			if (m.index === undefined || m[0].length === 0) continue;
			const mapped = mapFoldedRange(origIndex, m.index, m.index + m[0].length, text.length);
			spans.push({ start: mapped.start, end: mapped.end, phraseHit: true, termKey: phrase });
		}
	}

	// 2. Individual term spans
	for (const term of cleanTerms) {
		if (!wordBoundary && !prefixSet.size) {
			let from = 0;
			for (;;) {
				const idx = folded.indexOf(term, from);
				if (idx === -1) break;
				const mapped = mapFoldedRange(origIndex, idx, idx + term.length, text.length);
				spans.push({ start: mapped.start, end: mapped.end, phraseHit: false, termKey: term });
				from = idx + 1;
			}
			continue;
		}
		const re = buildTermRegex(term, { wordBoundary, prefix: prefixSet.has(term) });
		for (const m of folded.matchAll(re)) {
			if (m.index === undefined || m[0].length === 0) continue;
			const mapped = mapFoldedRange(origIndex, m.index, m.index + m[0].length, text.length);
			spans.push({ start: mapped.start, end: mapped.end, phraseHit: false, termKey: term });
		}
	}

	if (spans.length === 0) return [];

	spans.sort((a, b) => a.start - b.start || b.end - a.end || Number(b.phraseHit) - Number(a.phraseHit));
	const merged: MatchSpan[] = [{ ...spans[0] }];
	for (let i = 1; i < spans.length; i++) {
		const prev = merged[merged.length - 1];
		const cur = spans[i];
		if (cur.start <= prev.end) {
			if (cur.end > prev.end) prev.end = cur.end;
			if (cur.phraseHit) {
				prev.phraseHit = true;
				prev.termKey = cur.termKey;
			}
		} else {
			merged.push({ ...cur });
		}
	}
	return merged;
}

export function splitHighlight(text: string, terms: string[], opts?: HighlightOptions): HighlightSegment[] {
	if (!text) return [];
	const merged = collectHighlightSpans(text, terms, opts);
	if (merged.length === 0) return [{ text, hit: false }];

	const out: HighlightSegment[] = [];
	let cursor = 0;
	for (const span of merged) {
		if (span.start > cursor) {
			out.push({ text: text.slice(cursor, span.start), hit: false });
		}
		out.push({ text: text.slice(span.start, span.end), hit: true });
		cursor = span.end;
	}
	if (cursor < text.length) {
		out.push({ text: text.slice(cursor), hit: false });
	}
	return out;
}

export function splitJumpHighlight(
	text: string,
	terms: string[],
	opts?: HighlightOptions
): JumpHighlightSegment[] {
	if (!text) return [];
	const merged = collectHighlightSpans(text, terms, opts);
	if (merged.length === 0) return [{ text, hit: false }];

	const out: JumpHighlightSegment[] = [];
	let cursor = 0;
	for (const span of merged) {
		if (span.start > cursor) {
			out.push({ text: text.slice(cursor, span.start), hit: false });
		}
		out.push({
			text: text.slice(span.start, span.end),
			hit: true,
			phraseHit: span.phraseHit,
			termKey: span.termKey
		});
		cursor = span.end;
	}
	if (cursor < text.length) {
		out.push({ text: text.slice(cursor), hit: false });
	}
	return out;
}
