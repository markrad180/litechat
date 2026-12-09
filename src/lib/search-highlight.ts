export interface HighlightSegment {
	text: string;
	hit: boolean;
}

export function splitHighlight(text: string, terms: string[]): HighlightSegment[] {
	if (!text) return [];
	const cleanTerms = [...new Set(terms.map((t) => t.trim().toLowerCase()).filter(Boolean))].sort(
		(a, b) => b.length - a.length
	);
	if (cleanTerms.length === 0) return [{ text, hit: false }];

	const lower = text.toLowerCase();
	const spans: { start: number; end: number }[] = [];

	for (const term of cleanTerms) {
		let from = 0;
		for (;;) {
			const idx = lower.indexOf(term, from);
			if (idx === -1) break;
			spans.push({ start: idx, end: idx + term.length });
			from = idx + 1;
		}
	}

	if (spans.length === 0) return [{ text, hit: false }];

	spans.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged: { start: number; end: number }[] = [spans[0]];
	for (let i = 1; i < spans.length; i++) {
		const prev = merged[merged.length - 1];
		const cur = spans[i];
		if (cur.start <= prev.end) {
			if (cur.end > prev.end) prev.end = cur.end;
		} else {
			merged.push({ ...cur });
		}
	}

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
