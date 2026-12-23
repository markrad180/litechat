import { foldText } from './search-highlight.js';

export type HasFilter = 'attachment' | 'file' | 'image';
export type FromFilter = 'user' | 'assistant';

export interface SearchFilters {
	folder?: string;
	has?: HasFilter;
	from?: FromFilter;
	inTitle?: boolean;
	starred?: boolean;
}

export interface ExtractedSearchFilters {
	filters: SearchFilters;
	textQuery: string;
	filterCount: number;
}

interface ParsedOperator {
	key: 'folder' | 'has' | 'from' | 'in' | 'is';
	value: string;
	start: number;
	end: number;
}

const VALID_HAS = new Set<string>(['attachment', 'attachments', 'any', 'file', 'files', 'doc', 'image', 'images', 'img']);
const VALID_FROM = new Set<string>(['user', 'me', 'you', 'assistant', 'ai', 'bot']);

function normalizeHas(val: string): HasFilter | undefined {
	const v = val.toLowerCase();
	if (v === 'file' || v === 'files' || v === 'doc') return 'file';
	if (v === 'image' || v === 'images' || v === 'img') return 'image';
	if (v === 'attachment' || v === 'attachments' || v === 'any') return 'attachment';
	return undefined;
}

function normalizeFrom(val: string): FromFilter | undefined {
	const v = val.toLowerCase();
	if (v === 'user' || v === 'me' || v === 'you') return 'user';
	if (v === 'assistant' || v === 'ai' || v === 'bot') return 'assistant';
	return undefined;
}

function scanOperators(rawQuery: string): ParsedOperator[] {
	const ops: ParsedOperator[] = [];
	const len = rawQuery.length;
	let i = 0;

	while (i < len) {
		// Skip whitespace
		while (i < len && /\s/.test(rawQuery[i])) i++;
		if (i >= len) break;

		const tokenStart = i;

		// Skip standalone quoted phrase completely so operators inside quotes stay literal
		if (rawQuery[i] === '"' || rawQuery[i] === '“' || rawQuery[i] === '”') {
			i++;
			while (i < len && rawQuery[i] !== '"' && rawQuery[i] !== '”') i++;
			if (i < len) i++;
			continue;
		}

		// Read until whitespace or colon
		let colonIdx = -1;
		while (i < len && !/\s/.test(rawQuery[i]) && rawQuery[i] !== '"') {
			if (rawQuery[i] === ':' && colonIdx === -1) {
				colonIdx = i;
				break;
			}
			i++;
		}

		if (colonIdx === -1) {
			// Not an operator; consume remainder of token
			while (i < len && !/\s/.test(rawQuery[i])) i++;
			continue;
		}

		const rawKey = rawQuery.slice(tokenStart, colonIdx).toLowerCase();
		let valStart = colonIdx + 1;
		let value = '';
		let tokenEnd = valStart;

		if (valStart < len && (rawQuery[valStart] === '"' || rawQuery[valStart] === '“')) {
			valStart++;
			let j = valStart;
			while (j < len && rawQuery[j] !== '"' && rawQuery[j] !== '”') j++;
			value = rawQuery.slice(valStart, j).trim();
			tokenEnd = j < len ? j + 1 : j;
		} else {
			let j = valStart;
			while (j < len && !/\s/.test(rawQuery[j])) j++;
			value = rawQuery.slice(valStart, j);
			tokenEnd = j;
		}
		i = tokenEnd;

		if (!value) continue;

		if (rawKey === 'folder') {
			ops.push({ key: 'folder', value, start: tokenStart, end: tokenEnd });
		} else if (rawKey === 'has' && VALID_HAS.has(value.toLowerCase())) {
			ops.push({ key: 'has', value, start: tokenStart, end: tokenEnd });
		} else if (rawKey === 'from' && VALID_FROM.has(value.toLowerCase())) {
			ops.push({ key: 'from', value, start: tokenStart, end: tokenEnd });
		} else if (rawKey === 'in' && value.toLowerCase() === 'title') {
			ops.push({ key: 'in', value: 'title', start: tokenStart, end: tokenEnd });
		} else if (rawKey === 'is' && (value.toLowerCase() === 'starred' || value.toLowerCase() === 'star')) {
			ops.push({ key: 'is', value: 'starred', start: tokenStart, end: tokenEnd });
		}
	}

	return ops;
}

/**
 * Extracts recognized search filter operators (`folder:`, `has:`, `from:`, `in:title`, `is:starred`)
 * from a query while preserving quoted phrases, unrecognized `foo:bar` text (like URLs/ports),
 * and trailing whitespace on the remaining text query.
 */
export function extractSearchFilters(rawQuery: string): ExtractedSearchFilters {
	const ops = scanOperators(rawQuery);
	if (ops.length === 0) {
		return { filters: {}, textQuery: rawQuery, filterCount: 0 };
	}

	const filters: SearchFilters = {};
	for (const op of ops) {
		if (op.key === 'folder') {
			filters.folder = op.value;
		} else if (op.key === 'has') {
			const h = normalizeHas(op.value);
			if (h) filters.has = h;
		} else if (op.key === 'from') {
			const f = normalizeFrom(op.value);
			if (f) filters.from = f;
		} else if (op.key === 'in' && op.value === 'title') {
			filters.inTitle = true;
		} else if (op.key === 'is' && op.value === 'starred') {
			filters.starred = true;
		}
	}

	// Build remaining text query by removing operator spans
	let remaining = '';
	let cursor = 0;
	for (const op of ops) {
		remaining += rawQuery.slice(cursor, op.start);
		cursor = op.end;
	}
	remaining += rawQuery.slice(cursor);

	// Preserve a trailing space if the original query ended with text + space
	const trailingSpace = /\s$/.test(remaining) && remaining.trim().length > 0;
	const collapsed = remaining.replace(/\s+/g, ' ').trim();
	const textQuery = trailingSpace ? `${collapsed} ` : collapsed;

	const filterCount =
		(filters.folder ? 1 : 0) +
		(filters.has ? 1 : 0) +
		(filters.from ? 1 : 0) +
		(filters.inTitle ? 1 : 0) +
		(filters.starred ? 1 : 0);

	return { filters, textQuery, filterCount };
}

function formatOperator(key: keyof SearchFilters, value: string | boolean): string {
	if (key === 'folder' && typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return '';
		return /\s/.test(trimmed) ? `folder:"${trimmed.replace(/"/g, '')}"` : `folder:${trimmed}`;
	}
	if (key === 'has' && typeof value === 'string') return `has:${value}`;
	if (key === 'from' && typeof value === 'string') return `from:${value}`;
	if (key === 'inTitle' && value === true) return 'in:title';
	if (key === 'starred' && value === true) return 'is:starred';
	return '';
}

function matchesKey(op: ParsedOperator, key: keyof SearchFilters): boolean {
	if (key === 'folder') return op.key === 'folder';
	if (key === 'has') return op.key === 'has';
	if (key === 'from') return op.key === 'from';
	if (key === 'inTitle') return op.key === 'in';
	if (key === 'starred') return op.key === 'is';
	return false;
}

/**
 * Adds, replaces, or removes a filter operator inside `rawQuery` while keeping
 * the rest of the user's text query intact.
 */
export function setSearchFilter(
	rawQuery: string,
	key: keyof SearchFilters,
	value: string | boolean | undefined
): string {
	const ops = scanOperators(rawQuery).filter((op) => matchesKey(op, key));
	let without = '';
	let cursor = 0;
	for (const op of ops) {
		without += rawQuery.slice(cursor, op.start);
		cursor = op.end;
	}
	without += rawQuery.slice(cursor);
	const cleanRest = without.replace(/\s+/g, ' ').trim();

	if (!value) {
		return cleanRest;
	}
	const formatted = formatOperator(key, value);
	if (!formatted) return cleanRest;
	return cleanRest ? `${formatted} ${cleanRest}` : formatted;
}

/**
 * Removes all recognized filter operators from `rawQuery`, keeping only free text.
 */
export function clearSearchFilters(rawQuery: string): string {
	return extractSearchFilters(rawQuery).textQuery.trim();
}

export function foldFilterValue(val: string): string {
	return foldText(val).trim();
}
