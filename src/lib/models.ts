// Context keys servers use to report a model's window: vLLM/ninfer first, then the
// OpenAI-compatible conventions. First finite positive value wins.
const CONTEXT_KEYS = [
	'max_model_len',
	'max_context',
	'context_length',
	'max_context_length',
	'max_tokens',
	'max_input_tokens'
];

import type { ServerConfig } from '#lib/types.js';

// Working limit = ceiling × (1 − reserve). Ceiling: the active model's detected
// context, then the configured whole-model ceiling — and nothing else: an unknown
// ceiling returns null so callers don't trim against an assumed window.
// Pure so both the client (indicator) and server (trim) share one formula.
export function workingContext(cfg: ServerConfig, model: string, reserve = 0.11): number | null {
	const ceiling = cfg.modelContext?.[model] ?? cfg.contextWindow;
	if (!ceiling || !Number.isFinite(ceiling) || ceiling <= 0) return null;
	return Math.round(ceiling * (1 - reserve));
}

// Best-effort per-model vision signal from provider metadata. Only returns a value
// when the provider actually states it (so "no signal" stays undefined → optimistic).
// A *present* input_modalities list without "image" is a definitive no-vision.
function visionOf(rec: Record<string, unknown>): boolean | undefined {
	const caps = rec.capabilities;
	if (Array.isArray(caps)) return caps.includes('vision'); // Ollama-style ["completion","vision"]
	if (caps && typeof caps === 'object') {
		const v = (caps as { vision?: unknown }).vision;
		if (typeof v === 'boolean') return v;
	}
	if (typeof rec.vision === 'boolean') return rec.vision;
	const arch = rec.architecture;
	if (arch && typeof arch === 'object') {
		const mods = (arch as { input_modalities?: unknown }).input_modalities;
		if (Array.isArray(mods)) return mods.includes('image');
	}
	return undefined;
}

// Pure, so it's unit-testable. Tolerates non-conforming bodies (returns empty).
export function parseModels(body: unknown): {
	ids: string[];
	context: Record<string, number>;
	vision: Record<string, boolean>;
} {
	const out: { ids: string[]; context: Record<string, number>; vision: Record<string, boolean> } = {
		ids: [],
		context: {},
		vision: {}
	};
	if (typeof body !== 'object' || body === null) return out;
	const data = (body as { data?: unknown }).data;
	if (!Array.isArray(data)) return out;
	for (const m of data) {
		if (typeof m !== 'object' || m === null) continue;
		const rec = m as Record<string, unknown>;
		if (typeof rec.id !== 'string' || !rec.id) continue;
		out.ids.push(rec.id);
		for (const k of CONTEXT_KEYS) {
			const v = rec[k];
			if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
				out.context[rec.id] = v;
				break;
			}
		}
		const vision = visionOf(rec);
		if (vision !== undefined) out.vision[rec.id] = vision;
	}
	return out;
}
